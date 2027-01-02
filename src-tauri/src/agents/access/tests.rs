//! A chat's way in, as an engine uses it: over HTTP, against a library of two
//! courses of which the chat may reach one. No window and no engine.
use std::collections::BTreeSet;
use std::time::Duration;

use serde_json::{json, Value};

use super::super::permission::{group, Group};
use super::super::scope::Args;
use super::*;
use crate::db::{notes, organization, tasks, Store};

pub(in crate::agents) const AT: &str = "2026-12-15T12:00:00.000Z";

pub(in crate::agents) struct Library {
    pub store: Store,
    _folder: tempfile::TempDir,
}

/// `in`, in the chat's course, and `out`, in another. Everything that belongs
/// to the other course has "Hidden" in its name.
pub(in crate::agents) fn library() -> Library {
    let folder = tempfile::tempdir().unwrap();
    let store = Store::open(&folder.path().join("library.sqlite"), Default::default()).unwrap();
    for (id, name) in [("c-in", "Physics"), ("c-out", "Hidden course")] {
        let course = json!({"id":id,"name":name,"color":"#123456","icon":"book","order":0,
            "archived":false,"createdAt":AT,"updatedAt":AT});
        organization::upsert_course(&store, &serde_json::from_value(course).unwrap()).unwrap();
        let tag = json!({"id":format!("t-{id}"),"name":format!("{name} tag"),"color":"#123456",
            "namespace":null});
        organization::upsert_tag(&store, &serde_json::from_value(tag).unwrap()).unwrap();
    }
    for (id, title, course) in [
        ("in", "Entropy", "c-in"),
        ("in2", "Enthalpy", "c-in"),
        ("out", "Hidden note", "c-out"),
    ] {
        let paragraph =
            |text: &str| json!({"type":"paragraph","content":[{"type":"text","text":text}]});
        let note = json!({"id":id,"title":title,"courseId":course,"tagIds":[format!("t-{course}")],
            "doc":{"type":"doc","content":[paragraph("First words"),paragraph("Second words"),paragraph("Third words")]}});
        notes::create(&store, vec![serde_json::from_value(note).unwrap()], AT).unwrap();
    }
    for (id, title, course, note) in [
        ("k-in", "Revise", "c-in", "in"),
        ("k-out", "Hidden task", "c-out", "out"),
    ] {
        let task = json!({"id":id,"title":title,"details":"","status":"todo","priority":"none",
            "courseId":course,"parentId":null,"tagIds":[],"dueAt":null,"remindAt":null,
            "remindedAt":null,"recurrence":null,"completedAt":null,"lastCompletedAt":null,
            "trashedAt":null,"createdAt":AT,"updatedAt":AT,"order":0,"importKey":null});
        tasks::upsert(&store, &serde_json::from_value(task).unwrap()).unwrap();
        tasks::edit_link(&store, id, note, true).unwrap();
    }
    Library {
        store,
        _folder: folder,
    }
}

const ASKS: Rules = Rules {
    read_only: false,
    may_spend: false,
};

fn course() -> Scope {
    Scope::Course {
        course_id: "c-in".into(),
    }
}

async fn open(
    library: &Library,
    scope: Scope,
    rules: Rules,
    patience: Duration,
) -> (ChatAccess, mpsc::UnboundedReceiver<Event>) {
    open_for(library, scope, rules, Patience::Call(patience)).await
}

pub(in crate::agents) async fn open_for(
    library: &Library,
    scope: Scope,
    rules: Rules,
    patience: Patience,
) -> (ChatAccess, mpsc::UnboundedReceiver<Event>) {
    let reader = Reader {
        store: library.store.clone(),
        documents: None,
        similarity: false,
    };
    let bridge = Arc::new(McpBridge::detached());
    ChatAccess::open((bridge, reader), "Stand-in", scope, rules, patience)
        .await
        .unwrap()
}

#[derive(Clone)]
pub(in crate::agents) struct Engine {
    http: reqwest::Client,
    url: String,
    token: String,
    session: Option<String>,
}

impl Engine {
    pub(in crate::agents) async fn connect(url: &str, token: &str) -> Result<Self, u16> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut engine = Self {
            http: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(20))
                .build()
                .unwrap(),
            url: url.into(),
            token: token.into(),
            session: None,
        };
        let hello = json!({"protocolVersion":"2025-06-18","capabilities":{},
            "clientInfo":{"name":"stand-in","version":"1"}});
        engine.send("initialize", hello, Some(0)).await?;
        engine
            .send("notifications/initialized", json!({}), None)
            .await?;
        Ok(engine)
    }

    async fn to(access: &ChatAccess) -> Self {
        Self::connect(&access.url, &access.token).await.unwrap()
    }

    async fn send(&mut self, method: &str, params: Value, id: Option<u32>) -> Result<Value, u16> {
        let mut message = json!({"jsonrpc":"2.0","method":method,"params":params});
        if let Some(id) = id {
            message["id"] = json!(id);
        }
        let mut request = self
            .http
            .post(&self.url)
            .bearer_auth(&self.token)
            .header("accept", "application/json, text/event-stream")
            .json(&message);
        if let Some(session) = &self.session {
            request = request.header("mcp-session-id", session);
        }
        // Zero for a port that no longer answers.
        let reply = request.send().await.map_err(|_| 0u16)?;
        if !reply.status().is_success() {
            return Err(reply.status().as_u16());
        }
        if let Some(session) = reply.headers().get("mcp-session-id") {
            self.session = Some(session.to_str().unwrap().into());
        }
        let text = reply.text().await.map_err(|_| 0u16)?;
        let line = text.lines().find_map(|line| {
            serde_json::from_str(line.strip_prefix("data:").unwrap_or(line).trim()).ok()
        });
        Ok(line.unwrap_or_default())
    }

    async fn tools(&mut self) -> Vec<Value> {
        let listed = self.send("tools/list", json!({}), Some(1)).await.unwrap();
        listed["result"]["tools"].as_array().unwrap().clone()
    }

    pub(in crate::agents) async fn call(&mut self, tool: &str, args: Value) -> Outcome {
        let params = json!({"name":format!("notabene_{tool}"),"arguments":args});
        let reply = self
            .send("tools/call", params, Some(rand::random()))
            .await
            .unwrap();
        outcome(
            &serde_json::from_value(reply["result"].clone()).unwrap_or_else(|_| {
                panic!("{tool}: {reply}");
            }),
        )
    }

    /// Call without waiting for the answer.
    fn start(&self, tool: &'static str, args: Value) -> tokio::task::JoinHandle<Outcome> {
        let mut engine = self.clone();
        tokio::spawn(async move { engine.call(tool, args).await })
    }
}

fn code(outcome: &Outcome) -> &str {
    match outcome {
        Ok(_) => "ok",
        Err(error) => error["code"].as_str().unwrap_or("no code"),
    }
}

async fn asked(events: &mut mpsc::UnboundedReceiver<Event>) -> super::super::permission::Card {
    match next(events).await {
        Event::Asked(card) => card,
        other => panic!("expected a card, got {other:?}"),
    }
}

async fn next(events: &mut mpsc::UnboundedReceiver<Event>) -> Event {
    loop {
        let event = tokio::time::timeout(Duration::from_secs(10), events.recv())
            .await
            .expect("an event in time")
            .expect("an open chat");
        if !matches!(event, Event::Read { .. }) {
            return event;
        }
    }
}

fn text_of(library: &Library, id: &str) -> String {
    notes::get(&library.store, id)
        .unwrap()
        .unwrap()
        .doc
        .to_string()
}

fn append(text: &str) -> Value {
    json!({"noteId":"in","baseUpdatedAt":AT,"appendMarkdown":text})
}

const SOON: Duration = Duration::from_secs(10);

#[tokio::test]
async fn a_token_opens_its_own_port_only_and_dies_with_the_chat() {
    let library = library();
    let (one, _one) = open(&library, Scope::Library, ASKS, SOON).await;
    let (two, _two) = open(&library, Scope::Library, ASKS, SOON).await;
    assert_ne!(one.token, two.token);
    assert_ne!(one.alias, two.alias);
    for token in ["", "wrong", &two.token] {
        assert_eq!(Engine::connect(&one.url, token).await.err(), Some(401));
    }
    let mut engine = Engine::to(&one).await;
    assert_eq!(code(&engine.call("list_courses", json!({})).await), "ok");

    drop(one);
    let after = engine.send("tools/list", json!({}), Some(3)).await;
    assert!(matches!(after, Err(0 | 401)), "{after:?}");
    let mut other = Engine::to(&two).await;
    assert_eq!(code(&other.call("list_courses", json!({})).await), "ok");
}

#[tokio::test]
async fn every_tool_is_sorted_and_the_ones_that_are_off_are_not_offered() {
    let library = library();
    let may_spend = Rules {
        may_spend: true,
        ..ASKS
    };
    let (all, _events) = open(&library, Scope::Library, may_spend, SOON).await;
    let names = |tools: Vec<Value>| -> BTreeSet<String> {
        let name = |tool: &Value| tool["name"].as_str().unwrap()[PREFIX.len()..].to_owned();
        tools.iter().map(name).collect()
    };
    let every = names(Engine::to(&all).await.tools().await);
    assert_eq!(every.len(), 33);
    let of = |wanted: fn(Group) -> bool| -> BTreeSet<String> {
        let keep = |tool: &&String| wanted(group(tool).expect("every tool is sorted"));
        every.iter().filter(keep).cloned().collect()
    };
    let spends = of(|group| matches!(group, Group::Spend { .. }));
    let reads = of(|group| group == Group::Read);
    assert_eq!(spends.len(), 5);

    let (usual, mut events) = open(&library, Scope::Library, ASKS, SOON).await;
    let mut engine = Engine::to(&usual).await;
    assert_eq!(names(engine.tools().await), &every - &spends);
    for tool in &spends {
        assert_eq!(code(&engine.call(tool, json!({})).await), "SPENDING_OFF");
    }
    assert!(code(&engine.call("purge_notes", json!({})).await) == "UNKNOWN_TOOL");

    let read_only = Rules {
        read_only: true,
        may_spend: true,
    };
    let (shut, mut shut_events) = open(&library, Scope::Library, read_only, SOON).await;
    let mut engine = Engine::to(&shut).await;
    assert_eq!(names(engine.tools().await), reads);
    for tool in &every - &reads {
        let answer = engine.call(&tool, json!({})).await;
        assert_eq!(code(&answer), "PAIRING_READ_ONLY", "{tool}");
    }
    // None of it reached the student.
    assert!(events.try_recv().is_err() && shut_events.try_recv().is_err());
}

/// The arguments that carry an id, by tool. A new one fails here until
/// `scope.rs` has been read with it in mind.
#[tokio::test]
async fn every_argument_that_names_something_is_known_to_the_scope() {
    const KNOWN: [&str; 15] = [
        "attachmentId",
        "courseId",
        "imageAssetId",
        "noteId",
        "noteIds",
        "parentId",
        "sectionId",
        "sourceId",
        "tagId",
        "targetId",
        "taskId",
        "versionId",
        "copyFrom",
        "target",
        "createSection",
    ];
    fn walk(schema: &Value, found: &mut BTreeSet<String>) {
        if let Some(fields) = schema["properties"].as_object() {
            let named = |key: &&String| {
                key.ends_with("Id") || key.ends_with("Ids") || fields[*key].get("$ref").is_some()
            };
            found.extend(fields.keys().filter(named).cloned());
        }
        match schema {
            Value::Object(fields) => fields.values().for_each(|value| walk(value, found)),
            Value::Array(list) => list.iter().for_each(|value| walk(value, found)),
            _ => {}
        }
    }
    let library = library();
    let rules = Rules {
        may_spend: true,
        ..ASKS
    };
    let (access, _events) = open(&library, Scope::Library, rules, SOON).await;
    let mut found = BTreeSet::new();
    for tool in Engine::to(&access).await.tools().await {
        walk(&tool["inputSchema"], &mut found);
    }
    let unknown: Vec<_> = found
        .iter()
        .filter(|field| !KNOWN.contains(&field.as_str()))
        .collect();
    assert!(unknown.is_empty(), "{unknown:?}");
}

#[tokio::test]
async fn nothing_outside_the_scope_is_reached_or_named() {
    let note = |id: &str| json!({"noteId":id,"baseUpdatedAt":AT});
    let out = || json!([note("out")]);
    // Calls that must be refused, in both of the narrower scopes.
    let mut refused = vec![
        ("read_note", json!({"noteId":"out"})),
        ("list_tasks", json!({"noteId":"out"})),
        ("list_annotations", json!({"noteId":"out"})),
        (
            "read_attachment",
            json!({"noteId":"out","attachmentId":"a"}),
        ),
        ("list_versions", json!({"noteId":"out"})),
        ("read_version", json!({"noteId":"out","versionId":"v"})),
        ("find_related", json!({"noteId":"out"})),
        ("create_note", json!({"copyFrom":note("out")})),
        (
            "update_note",
            json!({"noteId":"out","baseUpdatedAt":AT,"title":"x"}),
        ),
        ("restore_notes", json!({"notes":out()})),
        ("archive_notes", json!({"notes":out()})),
        ("trash_notes", json!({"notes":out()})),
        ("merge_notes", json!({"notes":[note("in"),note("out")]})),
        (
            "link_mentions",
            json!({"links":[{"sourceId":"out","targetId":"in","baseUpdatedAt":AT}]}),
        ),
        (
            "manage_tags",
            json!({"noteId":"out","baseUpdatedAt":AT,"add":["x"]}),
        ),
        (
            "manage_tags",
            json!({"notes":[note("in"),note("out")],"add":["x"]}),
        ),
        (
            "manage_tags",
            json!({"rename":[{"tagId":"t-c-out","name":"x","namespace":null}]}),
        ),
        ("create_course", json!({"name":"x"})),
        (
            "export_notes",
            json!({"noteIds":["in","out"],"format":"html","fileName":"x"}),
        ),
        (
            "organize",
            json!({"moves":[{"noteId":"out","baseUpdatedAt":AT,"courseId":"c-in","sectionId":null}]}),
        ),
        ("create_task", json!({"title":"x","noteIds":["out"]})),
        ("create_task", json!({"title":"x","parentId":"k-out"})),
        ("update_task", json!({"taskId":"k-out","title":"x"})),
        ("complete_task", json!({"taskId":"k-out"})),
        ("link_task_note", json!({"taskId":"k-out","noteId":"in"})),
        ("link_task_note", json!({"taskId":"k-in","noteId":"out"})),
        ("review_lecture", json!({"noteId":"out"})),
        ("synthesize_notes", json!({"noteIds":["in","out"]})),
        (
            "generate_flashcards",
            json!({"noteIds":["in"],"target":note("out")}),
        ),
        ("visualize_note", json!({"noteId":"out","baseUpdatedAt":AT})),
    ];
    // Lists, which answer with what is in scope.
    let listed = [
        ("get_app_state", json!({}), ""),
        ("list_courses", json!({}), "Physics"),
        ("list_tags", json!({}), "Physics tag"),
        ("list_notes", json!({}), "Entropy"),
        ("list_notes", json!({"courseId":"c-out"}), ""),
        ("search_notes", json!({"query":"words"}), "Entropy"),
        (
            "search_notes",
            json!({"query":"course:\"Hidden course\" words"}),
            "",
        ),
        ("list_tasks", json!({}), "Revise"),
        ("list_tasks", json!({"courseId":"c-out"}), ""),
        ("find_mentions", json!({}), ""),
        ("find_related", json!({"noteId":"in"}), ""),
    ];
    let rules = Rules {
        may_spend: true,
        ..ASKS
    };
    let selection = Scope::Selection {
        note_ids: vec!["in".into()],
    };
    let covered: BTreeSet<&str> = refused
        .iter()
        .map(|(tool, _)| *tool)
        .chain(listed.iter().map(|(tool, ..)| *tool))
        // `define` takes words, and no ids.
        .chain(["define"])
        .collect();
    assert_eq!(covered.len(), 33, "a case for every tool");

    for scope in [selection, course()] {
        let library = library();
        if matches!(scope, Scope::Course { .. }) {
            refused.extend([
                ("update_note", json!({"noteId":"in","baseUpdatedAt":AT,"courseId":"c-out"})),
                ("update_note", json!({"noteId":"in","baseUpdatedAt":AT,"courseId":null})),
                ("update_task", json!({"taskId":"k-in","courseId":"c-out"})),
                ("organize", json!({"createSection":{"courseId":"c-out","name":"x"}})),
                ("organize", json!({"moves":[{"noteId":"in","baseUpdatedAt":AT,"courseId":"c-out","sectionId":null}]})),
            ]);
        }
        let (access, mut events) = open(&library, scope.clone(), rules, SOON).await;
        let mut engine = Engine::to(&access).await;
        for (tool, args) in &refused {
            let answer = engine.call(tool, args.clone()).await;
            assert_eq!(code(&answer), "SCOPE_DENIED", "{scope:?} {tool} {args}");
        }
        for (tool, args, shows) in &listed {
            let answer = engine.call(tool, args.clone()).await.unwrap().to_string();
            assert!(
                !answer.contains("Hidden"),
                "{scope:?} {tool} {args}: {answer}"
            );
            assert!(answer.contains(shows), "{scope:?} {tool} {args}: {answer}");
        }
        while let Ok(event) = events.try_recv() {
            assert!(matches!(event, Event::Read { .. }), "the student was asked");
        }
    }
}

#[test]
fn what_is_open_outside_the_scope_is_not_told() {
    let library = library();
    let guard = Guard::new(library.store.clone(), course());
    let state = |note: &str, task: &str| {
        json!({"openNoteId":note,"openNoteTitle":"N","openTaskId":task,"openTaskTitle":"T",
            "view":{"kind":"course","courseId":"c-out"},"selection":["in","out"]})
    };
    let mut hidden = state("out", "k-out");
    guard
        .leave("get_app_state", &Args::new(), &mut hidden)
        .unwrap();
    assert_eq!(
        hidden,
        json!({"openNoteId":null,"openNoteTitle":null,"openTaskId":null,"openTaskTitle":null,
            "view":null,"selection":["in"]})
    );
    let mut shown = state("in", "k-in");
    guard
        .leave("get_app_state", &Args::new(), &mut shown)
        .unwrap();
    assert_eq!(shown["openNoteTitle"], "N");
    assert_eq!(shown["openTaskTitle"], "T");
}

#[tokio::test]
async fn a_change_waits_for_an_answer_and_shows_what_it_will_write() {
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, SOON).await;
    let mut engine = Engine::to(&access).await;

    let edit = json!({"noteId":"in","baseUpdatedAt":AT,
        "patches":[{"index":1,"action":"replace","markdown":"Other words"}]});
    let waiting = engine.start("update_note", edit.clone());
    let card = asked(&mut events).await;
    assert!(!card.always);
    assert_eq!(card.change.notes[0].title, "Entropy");
    assert_eq!(card.change.hunks.len(), 1);
    assert_eq!(card.change.hunks[0].at, 1);
    assert_eq!(card.change.hunks[0].before, ["Second words"]);
    assert_eq!(card.change.hunks[0].after, ["Other words"]);
    assert!(!text_of(&library, "in").contains("Other words"));

    assert!(access.answer(&card.id, Decision::No));
    assert!(!access.answer(&card.id, Decision::Once), "answered already");
    assert_eq!(code(&waiting.await.unwrap()), "STUDENT_REFUSED");
    assert!(!text_of(&library, "in").contains("Other words"));
    // The same again is not put to the student twice.
    let again = engine.call("update_note", edit.clone()).await;
    assert_eq!(code(&again), "STUDENT_REFUSED");

    // In a later turn they may have changed their mind.
    access.end_turn();
    while events.try_recv().is_ok() {}
    let waiting = engine.start("update_note", edit);
    let card = asked(&mut events).await;
    assert!(access.answer(&card.id, Decision::Once));
    assert_eq!(code(&waiting.await.unwrap()), "ok");
    assert!(text_of(&library, "in").contains("Other words"));

    // Once was once.
    let _settled = next(&mut events).await;
    let waiting = engine.start("create_task", json!({"title":"Read chapter 2"}));
    let card = asked(&mut events).await;
    assert_eq!(card.change.courses[0].title, "Physics");
    access.stop();
    assert_eq!(code(&waiting.await.unwrap()), "STOPPED");
    assert_eq!(
        tasks::list(&library.store, &Default::default())
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn allowing_the_chat_covers_ordinary_changes_and_never_the_others() {
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, SOON).await;
    let mut engine = Engine::to(&access).await;

    let first = engine.start("create_task", json!({"title":"One"}));
    let card = asked(&mut events).await;
    let second = engine.start("create_note", json!({"title":"Two","markdown":"Text"}));
    let other = asked(&mut events).await;
    assert_eq!(other.change.hunks[0].after, ["Text"]);
    // One answer covers the change beside it too.
    assert!(access.answer(&card.id, Decision::Chat));
    assert_eq!(code(&first.await.unwrap()), "ok");
    let made = second.await.unwrap().unwrap();
    assert_eq!(made["courseId"], "c-in");

    while events.try_recv().is_ok() {}
    assert_eq!(
        code(&engine.call("update_note", append("More")).await),
        "ok"
    );
    // Still shown, after the fact.
    assert!(
        matches!(next(&mut events).await, Event::Allowed(card) if !card.change.hunks.is_empty())
    );
    assert!(matches!(
        next(&mut events).await,
        Event::Settled { outcome: Ok(_), .. }
    ));

    for (tool, args) in [
        (
            "trash_notes",
            json!({"notes":[{"noteId":"in2","baseUpdatedAt":AT}]}),
        ),
        (
            "trash_notes",
            json!({"notes":[{"noteId":made["id"],"baseUpdatedAt":made["updatedAt"]}]}),
        ),
    ] {
        let waiting = engine.start(tool, args);
        let card = asked(&mut events).await;
        assert!(card.always);
        // Even answered with "for this chat", it is asked the next time.
        assert!(access.answer(&card.id, Decision::Chat));
        assert_eq!(code(&waiting.await.unwrap()), "ok");
        let _settled = next(&mut events).await;
    }
}

#[tokio::test]
async fn a_late_answer_still_counts_and_is_reported() {
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, Duration::from_millis(300)).await;
    let mut engine = Engine::to(&access).await;

    let edit = append("Late words");
    assert_eq!(
        code(&engine.call("update_note", edit.clone()).await),
        "WAITING_FOR_STUDENT"
    );
    let card = asked(&mut events).await;
    assert!(matches!(next(&mut events).await, Event::Late(id) if id == card.id));
    // Asking again neither waits again nor shows a second card.
    assert_eq!(
        code(&engine.call("update_note", edit).await),
        "WAITING_FOR_STUDENT"
    );
    assert!(events.try_recv().is_err());
    assert!(!text_of(&library, "in").contains("Late words"));

    // The card outlives the turn that asked.
    access.end_turn();
    assert!(access.answer(&card.id, Decision::Once));
    let Event::Settled { id, late, outcome } = next(&mut events).await else {
        panic!("expected the end of the change");
    };
    assert!(late && id == card.id);
    assert_eq!(code(&outcome), "ok");
    assert!(text_of(&library, "in").contains("Late words"));
}

#[tokio::test]
async fn a_note_that_changes_under_an_open_card_is_not_overwritten() {
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, SOON).await;
    let engine = Engine::to(&access).await;

    let waiting = engine.start("update_note", append("From the agent"));
    let task = engine.start(
        "update_task",
        json!({"taskId":"k-in","title":"From the agent"}),
    );
    let cards = [asked(&mut events).await, asked(&mut events).await];

    let mut note = notes::get(&library.store, "in").unwrap().unwrap();
    note.title = "The student's title".into();
    note.updated_at = "2026-12-15T12:05:00.000Z".into();
    notes::upsert(&library.store, &note).unwrap();
    let mut mine = tasks::get(&library.store, "k-in").unwrap().unwrap();
    mine.title = "The student's task".into();
    mine.updated_at = note.updated_at.clone();
    tasks::upsert(&library.store, &mine).unwrap();

    for card in cards {
        assert!(access.answer(&card.id, Decision::Once));
    }
    assert_eq!(code(&waiting.await.unwrap()), "conflict");
    assert_eq!(code(&task.await.unwrap()), "conflict");
    let after = notes::get(&library.store, "in").unwrap().unwrap();
    assert_eq!(after.title, "The student's title");
    assert!(!after.doc.to_string().contains("From the agent"));
    let after = tasks::get(&library.store, "k-in").unwrap().unwrap();
    assert_eq!(after.title, "The student's task");
}

#[tokio::test]
async fn a_note_moved_out_of_the_course_under_an_open_card_is_left_alone() {
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, SOON).await;
    let engine = Engine::to(&access).await;
    let waiting = engine.start("link_task_note", json!({"taskId":"k-in","noteId":"in2"}));
    let card = asked(&mut events).await;
    let mut note = notes::get(&library.store, "in2").unwrap().unwrap();
    note.course_id = Some("c-out".into());
    notes::upsert(&library.store, &note).unwrap();
    assert!(access.answer(&card.id, Decision::Once));
    assert_eq!(code(&waiting.await.unwrap()), "SCOPE_DENIED");
}

#[tokio::test]
async fn what_cannot_happen_is_refused_without_asking() {
    let library = library();
    let (access, mut events) = open(&library, Scope::Library, ASKS, SOON).await;
    let mut engine = Engine::to(&access).await;
    let stale = "2020-01-01T00:00:00.000Z";
    for (tool, args, expected) in [
        (
            "update_note",
            json!({"noteId":"in","baseUpdatedAt":stale,"title":"x"}),
            "conflict",
        ),
        (
            "trash_notes",
            json!({"notes":[{"noteId":"in","baseUpdatedAt":stale}]}),
            "conflict",
        ),
        (
            "update_note",
            json!({"noteId":"gone","baseUpdatedAt":AT,"title":"x"}),
            "not_found",
        ),
        (
            "update_note",
            json!({"noteId":"in","baseUpdatedAt":AT}),
            "invalid_input",
        ),
        ("update_note", json!({"title":"x"}), "invalid_input"),
        ("complete_task", json!({"taskId":"gone"}), "not_found"),
        (
            "export_notes",
            json!({"noteIds":["in"],"format":"html","fileName":"../x"}),
            "invalid_input",
        ),
    ] {
        let answer = engine.call(tool, args.clone()).await;
        assert_eq!(code(&answer), expected, "{tool} {args}: {answer:?}");
    }
    assert!(events.try_recv().is_err());
}

#[tokio::test]
async fn a_replayed_program_does_not_make_things_twice() {
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, SOON).await;
    let mut engine = Engine::to(&access).await;
    let task = json!({"title":"Only once"});
    let (first, beside) = (
        engine.start("create_task", task.clone()),
        engine.start("create_task", task.clone()),
    );
    let card = asked(&mut events).await;
    assert!(access.answer(&card.id, Decision::Once));
    let made = first.await.unwrap().unwrap();
    assert_eq!(beside.await.unwrap().unwrap()["id"], made["id"]);
    // The replay opens a connection of its own.
    let again = Engine::to(&access)
        .await
        .call("create_task", task.clone())
        .await
        .unwrap();
    assert_eq!(again["id"], made["id"]);
    assert_eq!(again["alreadyDone"], true);
    assert_eq!(
        tasks::list(&library.store, &Default::default())
            .unwrap()
            .len(),
        3
    );

    // Asked for in another turn, it is another task.
    access.end_turn();
    while events.try_recv().is_ok() {}
    let waiting = engine.start("create_task", task);
    let card = asked(&mut events).await;
    assert!(access.answer(&card.id, Decision::Once));
    assert_ne!(waiting.await.unwrap().unwrap()["id"], made["id"]);
    assert_eq!(code(&engine.call("list_courses", json!({})).await), "ok");
}

/// While the student types, the note's revision moves on all the time. Their
/// editor can still place an edit to an older one, so the card compares with
/// the text the agent was shown. If it was shown none, there is no card.
#[tokio::test]
async fn an_edit_to_the_note_being_typed_in_is_shown_against_what_was_read() {
    let library = library();
    let reader = Reader {
        store: library.store.clone(),
        documents: None,
        similarity: false,
    };
    let bridge = Arc::new(McpBridge::detached());
    bridge.set_lease(Some("in".into()));
    let patience = Patience::Call(SOON);
    let (access, mut events) =
        ChatAccess::open((bridge, reader), "Stand-in", course(), ASKS, patience)
            .await
            .unwrap();
    let mut engine = Engine::to(&access).await;
    let typed = |at: &str, text: &str| {
        let mut note = notes::get(&library.store, "in").unwrap().unwrap();
        let paragraph = json!({"type":"paragraph","content":[{"type":"text","text":text}]});
        note.doc["content"]
            .as_array_mut()
            .unwrap()
            .insert(0, paragraph);
        note.updated_at = at.into();
        notes::upsert(&library.store, &note).unwrap();
    };

    typed("2026-12-15T12:01:00.000Z", "Typed first");
    let unseen = engine.call("update_note", append("x")).await;
    assert_eq!(code(&unseen), "conflict");

    let read = json!({"noteId":"in","format":"blocks"});
    let shown = engine.call("read_note", read).await.unwrap();
    typed("2026-12-15T12:02:00.000Z", "Typed since");
    let edit = json!({"noteId":"in","baseUpdatedAt":shown["updatedAt"],
        "patches":[{"index":2,"action":"replace","markdown":"Changed"}]});
    let _waiting = engine.start("update_note", edit);
    let card = asked(&mut events).await;
    assert_eq!(card.change.hunks[0].before, ["Second words"]);
    assert_eq!(card.change.hunks[0].after, ["Changed"]);
}

/// What the agent did in a turn goes back together, whoever answered when, and
/// the turn after it is left alone.
#[tokio::test]
async fn a_turn_is_undone_whole_and_a_late_card_is_its_own_turns() {
    use crate::db::runs;
    use notabene_core::note::undo::run::RunUndo;
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, Duration::from_millis(300)).await;
    let mut engine = Engine::to(&access).await;
    access.begin_turn("one");
    let waiting = engine.start("update_note", append("From the agent"));
    let card = asked(&mut events).await;
    assert!(access.journal("one").is_none(), "its card is still open");
    assert!(access.answer(&card.id, Decision::Chat));
    let saved = waiting.await.unwrap().unwrap();
    assert!(
        saved.get("doc").is_none() && saved["saved"] == true,
        "{saved}"
    );
    assert!(saved["text"].as_str().unwrap().contains("From the agent"));

    let tagged = json!({"noteId":"in2","baseUpdatedAt":AT,"add":["week 1"]});
    engine.call("manage_tags", tagged).await.unwrap();
    let made = json!({"title":"Summary","courseId":"c-in","markdown":"Words"});
    let made = engine.call("create_note", made).await.unwrap();
    engine
        .call("create_task", json!({"title":"Revise more"}))
        .await
        .unwrap();
    // Always asked about, and answered when the next turn has begun.
    let waiting = engine.start(
        "trash_notes",
        json!({"notes":[{"noteId":"in2","baseUpdatedAt":notes::get(&library.store, "in2").unwrap().unwrap().updated_at}]}),
    );
    let late = loop {
        if let Event::Asked(card) = next(&mut events).await {
            break card;
        }
    };
    assert_eq!(code(&waiting.await.unwrap()), "WAITING_FOR_STUDENT");
    access.end_turn();
    access.begin_turn("two");
    engine
        .call("create_task", json!({"title":"Of the next turn"}))
        .await
        .unwrap();
    assert!(access.answer(&late.id, Decision::Once));
    while access.journal("one").is_none() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    let journal = access.journal("one").unwrap();
    assert_eq!(journal.touched_notes.len(), 3, "{journal:?}");
    let mut number = 0;
    let undone = runs::undo(
        &library.store,
        "one",
        &journal,
        &Default::default(),
        &crate::commands::now(),
        || {
            number += 1;
            format!("undo-{number}")
        },
    )
    .unwrap();
    assert!(matches!(undone, RunUndo::Undone { .. }), "{undone:?}");
    let note = |id: &str| notes::get(&library.store, id).unwrap().unwrap();
    assert!(!text_of(&library, "in").contains("From the agent"));
    assert_eq!(note("in2").tag_ids, ["t-c-in"]);
    assert!(note("in2").trashed_at.is_none());
    assert!(note(made["id"].as_str().unwrap()).archived);
    let left = tasks::list(&library.store, &Default::default()).unwrap();
    let left: Vec<_> = left.iter().map(|task| task.title.as_str()).collect();
    assert!(left.contains(&"Of the next turn") && !left.contains(&"Revise more"));
}

#[tokio::test]
async fn what_was_allowed_for_one_course_is_not_allowed_for_the_library() {
    let library = library();
    let (access, mut events) = open(&library, course(), ASKS, SOON).await;
    let engine = Engine::to(&access).await;
    let first = engine.start("update_note", append("One"));
    let card = asked(&mut events).await;
    assert!(access.answer(&card.id, Decision::Chat));
    first.await.unwrap().unwrap();
    assert!(matches!(next(&mut events).await, Event::Settled { .. }));

    // The same, or less: nothing new is allowed by it.
    access.set_scope(Scope::Selection {
        note_ids: vec!["in2".into()],
    });
    access.set_scope(Scope::Selection {
        note_ids: vec!["in".into()],
    });
    let archive = |id: &str| json!({"notes":[{"noteId":id,"baseUpdatedAt":AT}]});
    let mut caller = engine.clone();
    let done = caller.call("archive_notes", json!({"notes":[]})).await;
    assert_ne!(code(&done), "ok");
    access.set_scope(Scope::Library);
    let wider = engine.start("archive_notes", archive("out"));
    let card = asked(&mut events).await;
    assert!(access.answer(&card.id, Decision::No));
    assert_eq!(code(&wider.await.unwrap()), "STUDENT_REFUSED");
}

#[tokio::test]
async fn turning_changes_off_counts_at_once() {
    let library = library();
    let (access, mut events) = open(&library, Scope::Library, ASKS, SOON).await;
    let mut engine = Engine::to(&access).await;
    let before = text_of(&library, "in");
    let waiting = engine.start("update_note", append("Too late"));
    let card = asked(&mut events).await;
    access.read_only(true);
    // Also a change that was asked for before.
    assert!(access.answer(&card.id, Decision::Chat));
    assert_eq!(code(&waiting.await.unwrap()), "PAIRING_READ_ONLY");
    let more = engine.call("update_note", append("Nor this")).await;
    assert_eq!(code(&more), "PAIRING_READ_ONLY");
    assert_eq!(code(&engine.call("list_courses", json!({})).await), "ok");
    assert_eq!(text_of(&library, "in"), before);

    access.read_only(false);
    engine.call("update_note", append("Now")).await.unwrap();
    assert!(text_of(&library, "in").contains("Now"));
}

#[tokio::test]
async fn a_section_of_another_course_is_refused_without_asking() {
    let library = library();
    for (id, course) in [("s-in", "c-in"), ("s-out", "c-out")] {
        let section = json!({"id":id,"courseId":course,"name":"Hidden week","order":0});
        organization::upsert_section(&library.store, &serde_json::from_value(section).unwrap())
            .unwrap();
    }
    let (access, mut events) = open(&library, course(), ASKS, SOON).await;
    let mut engine = Engine::to(&access).await;
    let to = |section: &str| json!({"noteId":"in","baseUpdatedAt":AT,"sectionId":section});
    let new = json!({"title":"New","sectionId":"s-out"});
    for (tool, args) in [("update_note", to("s-out")), ("create_note", new)] {
        let answer = engine.call(tool, args).await;
        assert_eq!(code(&answer), "not_found", "{tool}");
        assert!(!answer.unwrap_err().to_string().contains("Hidden"));
    }
    assert!(events.try_recv().is_err());
    let _waits = engine.start("update_note", to("s-in"));
    asked(&mut events).await;
}

#[tokio::test]
async fn a_program_gone_wrong_cannot_bury_the_student_in_cards() {
    let library = library();
    let (access, mut events) = open(&library, Scope::Library, ASKS, SOON).await;
    let mut engine = Engine::to(&access).await;
    let mut waiting = Vec::new();
    for number in 0..30 {
        waiting.push(engine.start("create_course", json!({"name":format!("C{number}")})));
        asked(&mut events).await;
    }
    let more = engine.call("create_course", json!({"name":"Last"})).await;
    assert_eq!(code(&more), "TOO_MANY_WAITING");
    access.stop();
    for call in waiting {
        assert_eq!(code(&call.await.unwrap()), "STOPPED");
    }
}

/// The list and the sidebar are read again for what a change is announced as
/// (`libraryChanges.ts`), whoever made it: this is the server Claude reaches,
/// too.
#[tokio::test]
async fn filing_and_trash_are_announced_for_the_list_and_the_sidebar() {
    use notabene_store::db::LibraryChange;
    let mut library = library();
    let (send, heard) = std::sync::mpsc::channel();
    let store = library.store.clone();
    library.store = store.with_changes(move |change| send.send(change).unwrap());
    let (access, mut events) = open(&library, Scope::Library, ASKS, SOON).await;
    let engine = Engine::to(&access).await;
    let at = |id: &str| {
        let note = notes::get(&library.store, id).unwrap().unwrap();
        json!({"noteId":id,"baseUpdatedAt":note.updated_at})
    };
    let sections = LibraryChange::Sections("c-in".into());
    let steps: [(&'static str, Value, Vec<LibraryChange>); 6] = [
        (
            "organize",
            json!({"createSection":{"courseId":"c-in","name":"Week 1"},"moves":[
                {"noteId":"out","baseUpdatedAt":AT,"courseId":"c-in","sectionId":"new"}]}),
            vec![sections, LibraryChange::Notes],
        ),
        (
            "create_course",
            json!({"name":"New"}),
            vec![LibraryChange::Courses],
        ),
        (
            "manage_tags",
            json!({"notes":[{"noteId":"in","baseUpdatedAt":AT}],"add":["exam"]}),
            vec![LibraryChange::Tags, LibraryChange::Notes],
        ),
        (
            "archive_notes",
            json!({"notes":[{"noteId":"in2","baseUpdatedAt":AT}]}),
            vec![LibraryChange::Notes],
        ),
        ("trash_notes", json!({}), vec![LibraryChange::Notes]),
        ("restore_notes", json!({}), vec![LibraryChange::Notes]),
    ];
    for (tool, mut args, expected) in steps {
        if args == json!({}) {
            args = json!({"notes":[at("in")]});
        }
        while heard.try_recv().is_ok() {}
        let call = engine.start(tool, args);
        let card = asked(&mut events).await;
        assert!(access.answer(&card.id, Decision::Once));
        call.await.unwrap().unwrap();
        assert!(matches!(next(&mut events).await, Event::Settled { .. }));
        let announced: Vec<_> = heard.try_iter().collect();
        for change in expected {
            assert!(announced.contains(&change), "{tool}: {announced:?}");
        }
    }
}
