//! Whole chats against an engine played here. It speaks ACP over a pipe and
//! uses the library as a real one does, over HTTP with the token it was given.
use std::sync::Arc;
use std::time::Duration;

use notabene_core::note::undo::run::RunUndo;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};

use super::*;
use crate::agents::access::tests::{library, open_for, Engine as Tools, Library, AT};
use crate::agents::history::tests::shelf;
use crate::agents::options::Kind;
use crate::agents::permission::{Patience, Rules};
use crate::agents::registry::engine;
use crate::agents::scope::Scope;
use crate::db::{notes, runs};

mod codex;

/// The engine's side of the pipe.
struct Played {
    lines: tokio::io::Lines<BufReader<tokio::io::ReadHalf<DuplexStream>>>,
    write: tokio::io::WriteHalf<DuplexStream>,
    alias: String,
    url: String,
    token: String,
}

impl Played {
    async fn hear(&mut self) -> Option<Value> {
        let line = self.lines.next_line().await.ok()??;
        Some(serde_json::from_str(&line).unwrap())
    }

    /// The next message of that method, which has to be the next one.
    async fn expect(&mut self, method: &str) -> Value {
        let message = self.hear().await.expect("a message");
        assert_eq!(message["method"], method, "{message}");
        message
    }

    async fn write(&mut self, mut message: Value) {
        message["jsonrpc"] = json!("2.0");
        let line = format!("{message}\n");
        let _ = self.write.write_all(line.as_bytes()).await;
    }

    async fn reply(&mut self, to: &Value, result: Value) {
        self.write(json!({"id":to["id"],"result":result})).await;
    }

    async fn update(&mut self, update: Value) {
        self.write(json!({"method":"session/update","params":{"sessionId":"s","update":update}}))
            .await;
    }

    async fn says(&mut self, text: &str) {
        self.update(
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}),
        )
        .await;
    }

    async fn hello(&mut self) {
        let hello = self.expect("initialize").await;
        let can = json!({"protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"http":true}},
            "authMethods":[{"id":"browser","name":"Sign in"},{"id":"api-key","name":"Key"}]});
        self.reply(&hello, can).await;
    }

    async fn session(&mut self) {
        let new = self.expect("session/new").await;
        let server = &new["params"]["mcpServers"][0];
        self.alias = server["name"].as_str().unwrap().into();
        self.url = server["url"].as_str().unwrap().into();
        let bearer = server["headers"][0]["value"].as_str().unwrap();
        self.token = bearer.strip_prefix("Bearer ").unwrap().into();
        let modes = json!({"currentModeId":"accept-edits","availableModes":[
            {"id":"accept-edits","name":"Edits"},{"id":"ask","name":"Ask"}]});
        self.reply(&new, json!({"sessionId":"s","modes":modes}))
            .await;
        let mode = self.expect("session/set_mode").await;
        assert_eq!(mode["params"]["modeId"], "ask");
        self.reply(&mode, json!({})).await;
    }

    async fn ready(&mut self) {
        self.hello().await;
        self.session().await;
    }

    /// The next prompt and all it says.
    async fn prompt(&mut self) -> (Value, String) {
        let prompt = self.expect("session/prompt").await;
        let parts = prompt["params"]["prompt"].as_array().unwrap();
        let text = parts.iter().map(|part| part["text"].as_str().unwrap());
        let text = text.collect::<Vec<_>>().join("\n");
        (prompt, text)
    }

    async fn end(&mut self, prompt: &Value, reason: &str) {
        self.reply(prompt, json!({"stopReason":reason})).await;
    }

    async fn tools(&self) -> Tools {
        Tools::connect(&self.url, &self.token).await.unwrap()
    }

    /// Ask for permission, and wait for what is chosen.
    async fn permission(&mut self, call: Value) -> Value {
        let options = json!([
            {"optionId":"always","name":"Always","kind":"allow_always"},
            {"optionId":"yes","name":"Once","kind":"allow_once"},
            {"optionId":"no","name":"No","kind":"reject_once"}]);
        self.write(json!({"id":"p","method":"session/request_permission",
            "params":{"sessionId":"s","toolCall":call,"options":options}}))
            .await;
        loop {
            let message = self.hear().await.unwrap();
            if message["id"] == "p" {
                return message["result"]["outcome"].clone();
            }
        }
    }
}

async fn open_with(library: &Library, patience: Patience) -> (Arc<Chat>, Played) {
    let (ours, theirs) = tokio::io::duplex(64 * 1024);
    let (output, input) = tokio::io::split(ours);
    let (read, write) = tokio::io::split(theirs);
    let new = Saved::new("chat-1", "vibe", "");
    let chat = open_on(library, patience, input, output, "/tmp".into(), new, None).await;
    (chat, played(read, write))
}

fn played(
    read: tokio::io::ReadHalf<DuplexStream>,
    write: tokio::io::WriteHalf<DuplexStream>,
) -> Played {
    Played {
        lines: BufReader::new(read).lines(),
        write,
        alias: String::new(),
        url: String::new(),
        token: String::new(),
    }
}

/// A chat that is kept at `place`, new or not.
async fn open_kept(library: &Library, place: &Place, saved: Saved) -> (Arc<Chat>, Played) {
    let (ours, theirs) = tokio::io::duplex(64 * 1024);
    let (output, input) = tokio::io::split(ours);
    let (read, write) = tokio::io::split(theirs);
    let patience = Patience::Call(Duration::from_secs(10));
    let (folder, place) = (place.folder.clone(), Some(place.clone()));
    let chat = open_on(library, patience, input, output, folder, saved, place).await;
    (chat, played(read, write))
}

async fn open_on(
    library: &Library,
    patience: Patience,
    input: impl AsyncWrite + Send + Unpin + 'static,
    output: impl AsyncRead + Send + Unpin + 'static,
    folder: PathBuf,
    saved: Saved,
    place: Option<Place>,
) -> Arc<Chat> {
    let scope = Scope::Course {
        course_id: "c-in".into(),
    };
    let rules = Rules {
        read_only: false,
        may_spend: false,
    };
    let (mut access, events) = open_for(library, scope, rules, patience).await;
    if !saved.alias.is_empty() {
        access.alias.clone_from(&saved.alias);
    }
    Chat::open(
        Opening {
            engine: engine(&saved.engine).unwrap(),
            access,
            events,
            picks: vec![Pick {
                kind: Kind::Model,
                value: "large".into(),
            }],
            guide: context::guide("en", "2027-01-01", ""),
            place,
            saved,
            back: context::back("2027-01-02"),
            tell: Box::new(|_| {}),
        },
        Ends {
            input: Box::new(input),
            output: Box::new(output),
            folder,
            process: None,
        },
    )
}

async fn open(library: &Library) -> (Arc<Chat>, Played) {
    open_with(library, Patience::Call(Duration::from_secs(10))).await
}

async fn until<T>(chat: &Chat, mut found: impl FnMut(&View) -> Option<T>) -> T {
    for _ in 0..3_000 {
        if let Some(found) = found(&chat.view()) {
            return found;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("never happened: {:?}", chat.view());
}

async fn becomes(chat: &Chat, state: State) -> View {
    until(chat, |view| (view.state == state).then(|| view.clone())).await
}

/// The id of the card that waits for an answer.
fn open_card(view: &View) -> Option<String> {
    view.lines.iter().find_map(|line| match &line.body {
        Body::Change {
            card,
            answer: Answer::Open,
            ..
        } => Some(card.id.clone()),
        Body::Ask {
            ask,
            answer: Answer::Open,
            ..
        } => Some(ask.clone()),
        _ => None,
    })
}

fn about_in() -> About {
    About {
        note_id: Some("in".into()),
        selection: Some("Second words".into()),
        ..About::default()
    }
}

fn say(chat: &Chat, text: &str) {
    chat.send(text.into(), About::default()).unwrap();
}

fn kinds(view: &View) -> Vec<String> {
    let kind = |line: &Line| serde_json::to_value(&line.body).unwrap()["kind"].clone();
    let kinds = view.lines.iter().map(kind);
    kinds.map(|kind| kind.as_str().unwrap().into()).collect()
}

fn undo(library: &Library, chat: &Chat, run_id: &str) -> Vec<Kept> {
    let journal = chat.journal(run_id).unwrap();
    let held = Default::default();
    let now = crate::commands::now();
    let undone = runs::undo(&library.store, run_id, &journal, &held, &now, || {
        format!("s-{:x}", rand::random::<u64>())
    });
    match undone.unwrap() {
        RunUndo::Undone { kept, .. } => kept,
        other => panic!("{other:?}"),
    }
}

/// What phase 4 is for: a conversation that edits a note and undoes it.
#[tokio::test]
async fn a_conversation_edits_a_note_and_undoes_it() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    // Written before the engine is ready.
    chat.send("Add a line".into(), about_in()).unwrap();
    assert_eq!(chat.view().waiting, ["Add a line"]);
    let playing = tokio::spawn(async move {
        engine.ready().await;
        let (first, told) = engine.prompt().await;
        for part in [
            "notabene_",
            "courseId c-in",
            "noteId in, updatedAt 2026",
            "Second words",
        ] {
            assert!(told.contains(part), "{part}: {told}");
        }
        assert!(told.ends_with("Add a line"));
        engine.says("I will ").await;
        engine.says("add it.").await;
        let mut tools = engine.tools().await;
        tools
            .call("read_note", json!({"noteId":"in"}))
            .await
            .unwrap();
        let edit = json!({"noteId":"in","baseUpdatedAt":AT,"appendMarkdown":"New line"});
        let call = json!({"toolCallId":"a","title":"Edit",
            "_meta":{"tool_name":format!("mcp_{}.notabene_update_note", engine.alias)}});
        // Its own question about our tool is answered by the card alone.
        assert_eq!(engine.permission(call).await["optionId"], "yes");
        let saved = tools.call("update_note", edit).await.unwrap();
        assert_eq!(saved["saved"], true);
        engine.says("Done.").await;
        engine.end(&first, "end_turn").await;
        let (second, told) = engine.prompt().await;
        assert!(told.contains("The student undid"), "{told}");
        assert!(
            !told.contains("empty: never look"),
            "the guide is said once"
        );
        engine.end(&second, "end_turn").await;
        engine
    });
    let card = until(&chat, open_card).await;
    assert_eq!(chat.view().state, State::Working);
    assert!(chat.answer(&card, Decision::Once));
    let view = becomes(&chat, State::Ready).await;
    assert_eq!(
        kinds(&view),
        ["student", "agent", "read", "change", "agent"]
    );
    let text = || {
        notes::get(&library.store, "in")
            .unwrap()
            .unwrap()
            .plain_text
    };
    assert!(text().contains("New line"));

    let run = view.lines[0].run_id.clone().unwrap();
    assert!(view
        .lines
        .iter()
        .all(|line| line.run_id.as_ref() == Some(&run)));
    let kept = undo(&library, &chat, &run);
    assert!(kept.is_empty() && !text().contains("New line"));
    chat.undone(&run, Default::default(), kept);
    say(&chat, "Thanks");
    let _engine = playing.await.unwrap();
    let view = becomes(&chat, State::Ready).await;
    assert_eq!(kinds(&view)[5..], ["undone", "student"]);
    assert!(chat.journal(&run).unwrap().touched_notes.is_empty());
}

#[tokio::test]
async fn stop_ends_the_turn_and_gives_back_what_was_not_sent() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        let (prompt, _) = engine.prompt().await;
        let call = json!({"toolCallId":"b","title":"bash","rawInput":{"command":"ls ~"}});
        assert_eq!(engine.permission(call).await["outcome"], "cancelled");
        // Sent after the answers, and only once.
        engine.expect("session/cancel").await;
        engine.end(&prompt, "cancelled").await;
        let (prompt, told) = engine.prompt().await;
        assert!(told.ends_with("Three"));
        engine.says("Still here").await;
        engine.end(&prompt, "end_turn").await;
        engine
    });
    until(&chat, open_card).await;
    say(&chat, "Two");
    assert!(chat.journal("any").is_err(), "no undo while it works");
    assert_eq!(chat.stop(), ["Two"]);
    let view = becomes(&chat, State::Ready).await;
    assert_eq!(kinds(&view), ["student", "ask", "notice"]);
    assert!(open_card(&view).is_none());
    say(&chat, "Three");
    playing.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn an_engine_that_does_not_stop_is_ended() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        engine.prompt().await;
        engine.says("On and on").await;
        // Hears the cancel, and then the end of the pipe.
        engine.expect("session/cancel").await;
        while engine.hear().await.is_some() {}
    });
    until(&chat, |view| (view.lines.len() == 2).then_some(())).await;
    let began = Instant::now();
    chat.stop();
    let view = becomes(&chat, State::Ended).await;
    assert_eq!(view.error.as_deref(), Some("ACP_UNRESPONSIVE"));
    assert!(began.elapsed() >= GRACE);
    playing.await.unwrap();
    assert_eq!(chat.send("More".into(), About::default()), Err("ACP_ENDED"));
}

#[tokio::test]
async fn a_crash_is_reported_and_the_turn_can_still_be_undone() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        engine.prompt().await;
        let edit = json!({"noteId":"in","baseUpdatedAt":AT,"appendMarkdown":"New line"});
        engine
            .tools()
            .await
            .call("update_note", edit)
            .await
            .unwrap();
        (engine.url.clone(), engine.token.clone())
    });
    let card = until(&chat, open_card).await;
    chat.answer(&card, Decision::Once);
    let (url, token) = playing.await.unwrap();
    let view = becomes(&chat, State::Ended).await;
    assert_eq!(view.error.as_deref(), Some("ACP_CRASHED"));
    assert!(Tools::connect(&url, &token).await.is_err());
    let run = view.lines[0].run_id.clone().unwrap();
    undo(&library, &chat, &run);
    let note = notes::get(&library.store, "in").unwrap().unwrap();
    assert!(!note.plain_text.contains("New line"));
}

#[tokio::test]
async fn the_engines_own_tools_are_asked_about_once_and_exactly() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        let (prompt, _) = engine.prompt().await;
        // A title that names our tool proves nothing.
        let title = format!("mcp_{}.notabene_update_note", engine.alias);
        let call = json!({"toolCallId":"b","title":title,"rawInput":{"command":"rm -rf ~"}});
        let first = engine.permission(call.clone()).await;
        let second = engine.permission(call).await;
        engine.end(&prompt, "end_turn").await;
        (first, second, engine)
    });
    let card = until(&chat, open_card).await;
    let shown = serde_json::to_string(&chat.view().lines).unwrap();
    assert!(shown.contains("rm -rf ~"));
    // *Allow for this chat* does not reach them.
    assert!(chat.answer(&card, Decision::Chat));
    let next = until(&chat, |view| open_card(view).filter(|id| *id != card)).await;
    chat.answer(&next, Decision::No);
    let (first, second, _engine) = playing.await.unwrap();
    assert_eq!(first["optionId"], "yes");
    assert_eq!(second["optionId"], "no");
}

#[tokio::test]
async fn signing_in_goes_on_with_what_was_written() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.hello().await;
        let new = engine.expect("session/new").await;
        let error = json!({"code":-32000,"message":"Authentication required"});
        engine.write(json!({"id":new["id"],"error":error})).await;
        let way = engine.expect("authenticate").await;
        assert_eq!(way["params"]["methodId"], "browser");
        engine.reply(&way, json!({})).await;
        engine.session().await;
        let (prompt, _) = engine.prompt().await;
        engine.end(&prompt, "end_turn").await;
        engine
    });
    let view = becomes(&chat, State::SignedOut).await;
    assert_eq!(view.waiting, ["One"]);
    // A key is never typed into NotaBene.
    assert_eq!(view.sign_in.len(), 1);
    chat.sign_in("api-key".into());
    chat.sign_in("browser".into());
    let _engine = playing.await.unwrap();
    becomes(&chat, State::Ready).await;
}

#[tokio::test]
async fn an_engine_that_leaves_the_asking_mode_is_ended() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        engine.prompt().await;
        engine
            .update(json!({"sessionUpdate":"current_mode_update","currentModeId":"auto-approve"}))
            .await;
        engine
    });
    let view = becomes(&chat, State::Ended).await;
    assert_eq!(view.error.as_deref(), Some("ACP_CANNOT_ASK"));
    playing.await.unwrap();
}

#[tokio::test]
async fn the_agent_is_told_of_an_answer_that_came_late() {
    let library = library();
    let patience = Patience::Call(Duration::from_millis(200));
    let (chat, mut engine) = open_with(&library, patience).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        let (prompt, _) = engine.prompt().await;
        let edit = json!({"noteId":"in","baseUpdatedAt":AT,"appendMarkdown":"New line"});
        let waits = engine.tools().await.call("update_note", edit).await;
        assert_eq!(waits.unwrap_err()["code"], "WAITING_FOR_STUDENT");
        engine.end(&prompt, "end_turn").await;
        let (prompt, told) = engine.prompt().await;
        assert!(told.contains("allowed it, and it is done"), "{told}");
        engine.end(&prompt, "end_turn").await;
        engine
    });
    let card = until(&chat, |view| {
        view.lines.iter().find_map(|line| match &line.body {
            Body::Change {
                card,
                answer: Answer::Late,
                ..
            } => Some(card.id.clone()),
            _ => None,
        })
    })
    .await;
    let view = becomes(&chat, State::Ready).await;
    let run = view.lines[0].run_id.clone().unwrap();
    assert!(chat.journal(&run).is_err(), "its card is still open");
    assert!(chat.answer(&card, Decision::Once));
    let _engine = playing.await.unwrap();
    becomes(&chat, State::Ready).await;
    // The change is the first turn's, though it was made after it.
    assert_eq!(chat.journal(&run).unwrap().touched_notes.len(), 1);
}

/// Codex ends its turn when a program of its takes long, with the call still
/// under way.
#[tokio::test]
async fn the_agent_is_told_what_came_of_a_card_its_turn_left_open() {
    let library = library();
    let (chat, mut engine) = open_with(&library, Patience::Call(Duration::from_secs(60))).await;
    say(&chat, "One");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        let (prompt, _) = engine.prompt().await;
        let mut tools = engine.tools().await;
        let edit = json!({"noteId":"in","baseUpdatedAt":AT,"appendMarkdown":"New line"});
        let call = tokio::spawn(async move { tools.call("update_note", edit).await });
        // Its turn goes on until the card is there.
        tokio::time::sleep(Duration::from_millis(500)).await;
        engine.end(&prompt, "end_turn").await;
        let (prompt, told) = engine.prompt().await;
        assert!(told.contains("allowed it, and it is done"), "{told}");
        engine.end(&prompt, "end_turn").await;
        call.await.unwrap().unwrap();
        engine
    });
    let card = until(&chat, |view| {
        view.lines.iter().find_map(|line| match &line.body {
            Body::Change {
                card,
                answer: Answer::Late,
                ..
            } => Some(card.id.clone()),
            _ => None,
        })
    })
    .await;
    assert!(chat.answer(&card, Decision::Once));
    let _engine = playing.await.unwrap();
    becomes(&chat, State::Ready).await;
}

/// A yes would pick the first answer for the student.
#[tokio::test]
async fn a_question_with_several_answers_is_not_answered_for_the_student() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    say(&chat, "One");
    engine.ready().await;
    engine.prompt().await;
    engine
        .write(
            json!({"id":"q","method":"session/request_permission","params":{"sessionId":"s",
            "toolCall":{"toolCallId":"q","title":"Which one?"},"options":[
                {"optionId":"a","name":"The first","kind":"allow_once"},
                {"optionId":"b","name":"The second","kind":"allow_once"},
                {"optionId":"skip","name":"Skip","kind":"reject_once"}]}}),
        )
        .await;
    let reply = loop {
        let message = engine.hear().await.unwrap();
        if message["id"] == "q" {
            break message;
        }
    };
    assert_eq!(reply["result"]["outcome"]["optionId"], "skip");
}

/// An engine whose model and effort can be chosen, as the real ones do.
fn listed(mode: &str, model: &str, effort: &str) -> Value {
    json!([
        {"id":"mode","category":"mode","type":"select","name":"Mode","currentValue":mode,
         "options":[{"value":"ask","name":"Ask"},{"value":"auto","name":"Auto"}]},
        {"id":"m","category":"model","type":"select","name":"Model","currentValue":model,
         "options":[{"value":"small","name":"Small"},{"value":"large","name":"Large"}]},
        {"id":"t","category":"thought_level","type":"select","name":"Thinking","currentValue":effort,
         "options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}])
}

#[tokio::test]
async fn the_model_and_effort_are_the_students_to_choose() {
    let library = library();
    let (chat, mut engine) = open(&library).await;
    let playing = tokio::spawn(async move {
        engine.hello().await;
        let new = engine.expect("session/new").await;
        let first = json!({"sessionId":"s","configOptions":listed("auto", "small", "low")});
        engine.reply(&new, first).await;
        // What they chose the last time comes before the mode, which is checked last.
        for (option, value, now) in [
            ("m", "large", listed("auto", "large", "low")),
            ("mode", "ask", listed("ask", "large", "low")),
            ("t", "high", listed("ask", "large", "high")),
        ] {
            let set = engine.expect("session/set_config_option").await;
            assert_eq!(set["params"]["configId"], option);
            assert_eq!(set["params"]["value"], value);
            engine.reply(&set, json!({"configOptions":now})).await;
        }
        let (prompt, _) = engine.prompt().await;
        engine.end(&prompt, "end_turn").await;
        // One that cannot be had is said, and the chat goes on.
        let set = engine.expect("session/set_config_option").await;
        let error = json!({"code":-32602,"message":"Not in your plan"});
        engine.write(json!({"id":set["id"],"error":error})).await;
        // One that would end the asking ends the chat.
        let set = engine.expect("session/set_config_option").await;
        let now = listed("auto", "small", "high");
        engine.reply(&set, json!({"configOptions":now})).await;
        engine
    });
    let pick = |kind, value: &str| Pick {
        kind,
        value: value.into(),
    };
    let on = |view: &View| -> Vec<String> {
        let options = view.options.iter();
        options.map(|option| option.current.clone()).collect()
    };
    assert_eq!(chat.choose(pick(Kind::Effort, "high")), Err("ACP_BUSY"));
    assert_eq!(on(&becomes(&chat, State::Ready).await), ["large", "low"]);
    chat.choose(pick(Kind::Effort, "high")).unwrap();
    until(&chat, |view| (on(view) == ["large", "high"]).then_some(())).await;
    say(&chat, "One");
    until(&chat, |view| (view.lines.len() == 1).then_some(())).await;
    becomes(&chat, State::Ready).await;
    chat.choose(pick(Kind::Model, "small")).unwrap();
    let view = until(&chat, |view| view.error.is_some().then(|| view.clone())).await;
    assert_eq!(view.error.as_deref(), Some("ACP_OPTION"));
    assert_eq!(
        (on(&view), view.state),
        (vec!["large".into(), "high".into()], State::Ready)
    );
    chat.choose(pick(Kind::Model, "small")).unwrap();
    let view = becomes(&chat, State::Ended).await;
    assert_eq!(view.error.as_deref(), Some("ACP_CANNOT_ASK"));
    playing.await.unwrap();
}

/// The scope goes with the message. A card shown before that stays what it was.
#[tokio::test]
async fn each_message_says_what_may_be_reached() {
    let library = library();
    let patience = Patience::Call(Duration::from_millis(200));
    let (chat, mut engine) = open_with(&library, patience).await;
    let about = |scope| About {
        scope: Some(scope),
        ..About::default()
    };
    chat.send("One".into(), about(Scope::Library)).unwrap();
    let playing = tokio::spawn(async move {
        engine.ready().await;
        let (prompt, told) = engine.prompt().await;
        assert!(told.contains("You may reach the whole library"), "{told}");
        let mut tools = engine.tools().await;
        tools
            .call("read_note", json!({"noteId":"out"}))
            .await
            .unwrap();
        let edit = json!({"noteId":"out","baseUpdatedAt":AT,"appendMarkdown":"New line"});
        let waits = tools.call("update_note", edit).await;
        assert_eq!(waits.unwrap_err()["code"], "WAITING_FOR_STUDENT");
        engine.end(&prompt, "end_turn").await;
        let (prompt, told) = engine.prompt().await;
        assert!(told.contains("only these notes: \"Entropy\""), "{told}");
        assert!(told.contains("picked this") && told.ends_with("The procedure"));
        let read = tools.call("read_note", json!({"noteId":"out"})).await;
        assert_eq!(read.unwrap_err()["code"], "SCOPE_DENIED");
        engine.end(&prompt, "end_turn").await;
        let (prompt, told) = engine.prompt().await;
        assert!(told.contains("allowed it, and it is done"), "{told}");
        engine.end(&prompt, "end_turn").await;
        engine
    });
    let card = until(&chat, |view| {
        view.lines.iter().find_map(|line| match &line.body {
            Body::Change {
                card,
                answer: Answer::Late,
                ..
            } => Some(card.id.clone()),
            _ => None,
        })
    })
    .await;
    becomes(&chat, State::Ready).await;
    let skill = About {
        shown: Some("After the lecture".into()),
        ..about(Scope::Selection {
            note_ids: vec!["in".into()],
        })
    };
    chat.send("The procedure".into(), skill).unwrap();
    until(&chat, |view| {
        let shown = |line: &Line| matches!(&line.body, Body::Student { text } if text == "After the lecture");
        view.lines.iter().any(shown).then_some(())
    })
    .await;
    becomes(&chat, State::Ready).await;
    assert!(chat.answer(&card, Decision::Once));
    let _engine = playing.await.unwrap();
    let note = notes::get(&library.store, "out").unwrap().unwrap();
    assert!(note.plain_text.contains("New line"));
}

/// The engine's answer to `session/resume`, or to `session/load` where that is
/// what it knows.
impl Played {
    async fn goes_on(&mut self, method: &str, first: &First) {
        let again = self.expect(method).await;
        assert_eq!(again["params"]["sessionId"], "s");
        assert_eq!(again["params"]["cwd"], first.folder.to_str().unwrap());
        let server = &again["params"]["mcpServers"][0];
        // The tools have the name it knows, behind a new key.
        assert_eq!(server["name"], first.alias.as_str());
        let bearer = server["headers"][0]["value"].as_str().unwrap();
        self.token = bearer.strip_prefix("Bearer ").unwrap().into();
        assert_ne!(self.token, first.token);
        self.url = server["url"].as_str().unwrap().into();
        if method == "session/load" {
            self.says("All that was said before").await;
        }
        let modes = json!({"currentModeId":"accept-edits","availableModes":[
            {"id":"accept-edits","name":"Edits"},{"id":"ask","name":"Ask"}]});
        self.reply(&again, json!({"modes":modes})).await;
        let mode = self.expect("session/set_mode").await;
        assert_eq!(mode["params"]["modeId"], "ask");
        self.reply(&mode, json!({})).await;
    }

    async fn cannot(&mut self, method: &str) {
        let asked = self.expect(method).await;
        let error = json!({"code":-32602,"message":"No such session"});
        self.write(json!({"id":asked["id"],"error":error})).await;
    }
}

/// What a second engine is held to of the first one.
struct First {
    folder: PathBuf,
    alias: String,
    token: String,
}

/// A chat in which a note was changed, left as quitting leaves it.
async fn earlier(library: &Library, place: &Place) -> (First, String) {
    let new = Saved::new("chat-1", "vibe", "");
    let (chat, mut engine) = open_kept(library, place, new).await;
    say(&chat, "Add a line");
    let playing = tokio::spawn(async move {
        engine.ready().await;
        let (prompt, _) = engine.prompt().await;
        let edit = json!({"noteId":"in","baseUpdatedAt":AT,"appendMarkdown":"New line"});
        let mut tools = engine.tools().await;
        tools.call("update_note", edit).await.unwrap();
        engine.says(&format!("My key is {}", engine.token)).await;
        engine.end(&prompt, "end_turn").await;
        engine
    });
    let card = until(&chat, open_card).await;
    assert!(chat.answer(&card, Decision::Chat));
    let engine = playing.await.unwrap();
    let view = becomes(&chat, State::Ready).await;
    chat.leave().await;
    assert!(Tools::connect(&engine.url, &engine.token).await.is_err());
    let first = First {
        folder: place.folder.clone(),
        alias: engine.alias,
        token: engine.token,
    };
    (first, view.lines[0].run_id.clone().unwrap())
}

#[tokio::test]
async fn a_chat_that_was_left_goes_on_and_can_still_be_undone() {
    for method in ["session/resume", "session/load"] {
        let library = library();
        let root = tempfile::tempdir().unwrap();
        let place = shelf(root.path())
            .place(&crate::agents::history::new_id())
            .unwrap();
        let (first, run) = earlier(&library, &place).await;
        let saved = place.read().unwrap();
        assert!(!serde_json::to_string(&saved)
            .unwrap()
            .contains(&first.token));
        assert_eq!(saved.title, "Add a line");
        let view = saved.clone().view().unwrap();
        assert_eq!((view.state, view.lines.len()), (State::Saved, 3));

        let (chat, mut engine) = open_kept(&library, &place, saved).await;
        assert_eq!(chat.view().lines.len(), 3, "shown before it is ready");
        say(&chat, "And another");
        let playing = tokio::spawn(async move {
            engine.hello().await;
            if method == "session/load" {
                engine.cannot("session/resume").await;
            }
            engine.goes_on(method, &first).await;
            let (prompt, told) = engine.prompt().await;
            assert!(told.contains("Today is 2027-01-02"), "{told}");
            assert!(!told.contains("empty: never look"), "the guide is there");
            let mut tools = engine.tools().await;
            let note = tools.call("read_note", json!({"noteId":"in"})).await;
            let at = note.unwrap()["updatedAt"].clone();
            let edit = json!({"noteId":"in","baseUpdatedAt":at,"appendMarkdown":"Another"});
            tools.call("update_note", edit).await.unwrap();
            engine.end(&prompt, "end_turn").await;
            engine
        });
        // What was allowed for the chat is asked again, under another name.
        let card = until(&chat, open_card).await;
        assert_ne!(card, "change-1");
        chat.answer(&card, Decision::Once);
        let _engine = playing.await.unwrap();
        let view = becomes(&chat, State::Ready).await;
        let shown = kinds(&view);
        assert_eq!(
            shown,
            ["student", "change", "agent", "student", "read", "change"]
        );
        let second = view.lines[3].run_id.clone().unwrap();
        for run in [&second, &run] {
            let kept = undo(&library, &chat, run);
            chat.undone(run, Default::default(), kept);
        }
        let note = notes::get(&library.store, "in").unwrap().unwrap();
        assert!(!note.plain_text.contains("New line"));
        // An undo is written down at once.
        assert!(place.read().unwrap().journals.is_empty());
        chat.leave().await;
    }
}

#[tokio::test]
async fn an_engine_that_forgot_is_told_how_it_ended() {
    let library = library();
    let root = tempfile::tempdir().unwrap();
    let place = shelf(root.path())
        .place(&crate::agents::history::new_id())
        .unwrap();
    earlier(&library, &place).await;
    let (chat, mut engine) = open_kept(&library, &place, place.read().unwrap()).await;
    say(&chat, "Go on");
    let playing = tokio::spawn(async move {
        engine.hello().await;
        engine.cannot("session/resume").await;
        engine.cannot("session/load").await;
        engine.session().await;
        let (prompt, told) = engine.prompt().await;
        assert!(told.contains("empty: never look"), "the guide again");
        assert!(told.contains("Student: Add a line"), "{told}");
        engine.end(&prompt, "end_turn").await;
        engine
    });
    let _engine = playing.await.unwrap();
    let view = becomes(&chat, State::Ready).await;
    assert_eq!(kinds(&view)[3..], ["notice", "student"]);
}

#[tokio::test]
async fn a_chat_is_written_down_while_it_works_and_not_when_nothing_was_said() {
    let library = library();
    let root = tempfile::tempdir().unwrap();
    let shelf = shelf(root.path());
    let place = shelf.place(&crate::agents::history::new_id()).unwrap();
    std::fs::create_dir_all(&place.folder).unwrap();
    let new = || Saved::new("chat-1", "vibe", "");
    let (chat, mut engine) = open_kept(&library, &place, new()).await;
    engine.ready().await;
    becomes(&chat, State::Ready).await;
    chat.leave().await;
    assert!(!place.folder.exists() && shelf.storage().count == 0);

    let (chat, mut engine) = open_kept(&library, &place, new()).await;
    say(&chat, "One");
    engine.ready().await;
    engine.prompt().await;
    engine.says("I am at it").await;
    // The app ends here, without a word.
    let saved = loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        if let Ok(saved) = place.read() {
            if saved.lines.len() == 3 {
                break saved;
            }
        }
    };
    let last = serde_json::to_value(&saved.lines[2].body).unwrap();
    assert_eq!(last["notice"], "stopped");
    chat.leave().await;

    // Once left, the file is no longer the chat's to write.
    place.delete().unwrap();
    chat.save();
    assert!(place.read().is_err());
}

/// Chats can quote notes, and lie beside the library in its usual place.
#[tokio::test]
async fn no_chat_is_in_a_backup() {
    let library = library();
    let root = tempfile::tempdir().unwrap();
    let shelf =
        crate::agents::history::Shelf::new(root.path(), root.path(), root.path().join("work"));
    let place = shelf.place(&crate::agents::history::new_id()).unwrap();
    earlier(&library, &place).await;
    let words = "Add a line";
    assert!(serde_json::to_string(&place.read().unwrap())
        .unwrap()
        .contains(words));
    let exported = crate::db::transfer::export_library(&library.store).unwrap();
    assert!(!serde_json::to_string(&exported).unwrap().contains(words));
    let archive = root.path().join("one.notabene-backup");
    let assets = root.path().join("assets");
    let job = crate::backup::Job::silent();
    crate::backup::write_archive(&exported, &assets, &archive, &job).unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(archive).unwrap()).unwrap();
    for n in 0..archive.len() {
        let mut file = archive.by_index(n).unwrap();
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut file, &mut bytes).unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(!file.name().unwrap().contains("agent-chats") && !text.contains(words));
    }
}

/// The same conversation with the real Vibe, on a scripted model and with no
/// account: `cargo test --lib real_vibe -- --ignored --nocapture`.
#[tokio::test]
#[ignore = "starts the Vibe installed on this Mac"]
async fn real_vibe_holds_a_conversation() {
    use crate::agents::access::live::{serve_model, start};
    let library = library();
    let home = tempfile::tempdir().unwrap();
    let mut vibe = start(home.path(), serve_model().await);
    let (input, output) = (vibe.stdin.take().unwrap(), vibe.stdout.take().unwrap());
    let patience = engine("vibe").unwrap().patience;
    let folder = home.path().to_path_buf();
    let kept = shelf(home.path());
    let id = crate::agents::history::new_id();
    let place = kept.place(&id).unwrap();
    let new = Saved::new(&id, "vibe", "");
    let chat = open_on(
        &library,
        patience,
        input,
        output,
        folder.clone(),
        new,
        Some(place.clone()),
    )
    .await;
    let alias = chat.access.alias.clone();
    let program =
        |code: &str| format!("<<<{code}>>>").replace("TOOLS", &format!("tools.mcp_{alias}"));

    chat.send(
        program(&format!(
            "await TOOLS.notabene_read_note({{ noteId: 'in' }}); return await TOOLS.notabene_update_note({{ noteId: 'in', baseUpdatedAt: '{AT}', appendMarkdown: 'Written by Vibe' }});"
        )),
        about_in(),
    )
    .unwrap();
    let card = until(&chat, open_card).await;
    for line in chat.view().lines {
        println!("{}", serde_json::to_string(&line.body).unwrap());
    }
    assert!(card.starts_with("change-"), "only our own card: {card}");
    assert!(chat.answer(&card, Decision::Once));
    let view = becomes(&chat, State::Ready).await;
    for line in &view.lines {
        println!("{}", serde_json::to_string(&line.body).unwrap());
    }
    let text = || {
        notes::get(&library.store, "in")
            .unwrap()
            .unwrap()
            .plain_text
    };
    assert!(text().contains("Written by Vibe"));
    let run = view.lines[0].run_id.clone().unwrap();
    let kept = undo(&library, &chat, &run);
    chat.undone(&run, Default::default(), kept);
    assert!(!text().contains("Written by Vibe"));

    // Its model and effort, and whether choosing one is written to its settings.
    let settings = || {
        let output = std::process::Command::new("grep")
            .args(["-rlE", "thinking|active_model|effort"])
            .arg(home.path())
            .output()
            .unwrap();
        let files = String::from_utf8_lossy(&output.stdout).into_owned();
        let read = |file: &str| std::fs::read_to_string(file).unwrap_or_default();
        files
            .lines()
            .filter(|file| file.ends_with("toml"))
            .map(read)
            .collect::<String>()
    };
    let before = settings();
    for option in chat.view().options {
        println!(
            "{:?}: {} of {:?}",
            option.kind, option.current, option.choices
        );
        let other = option
            .choices
            .iter()
            .find(|one| one.value != option.current);
        // And back: the other model is a real one, and this home has no account.
        for value in [other.unwrap().value.clone(), option.current.clone()] {
            let (kind, wanted) = (option.kind, value.clone());
            chat.choose(Pick { kind, value }).unwrap();
            until(&chat, |view| {
                let now = view.options.iter().find(|one| one.kind == kind);
                now.is_none_or(|one| one.current == wanted).then_some(())
            })
            .await;
        }
    }
    println!("settings changed by choosing: {}", before != settings());

    // Stopped with a card open: Vibe ends the turn, and goes on.
    chat.send(
        program("return await TOOLS.notabene_create_task({ title: 'Never' });"),
        About::default(),
    )
    .unwrap();
    until(&chat, open_card).await;
    let began = Instant::now();
    chat.stop();
    let view = becomes(&chat, State::Ready).await;
    println!("stopped in {:?}", began.elapsed());
    assert!(open_card(&view).is_none());
    chat.send("Hello".into(), About::default()).unwrap();
    let view = until(&chat, |view| {
        let spoke = matches!(&view.lines.last()?.body, Body::Agent { .. });
        (spoke && view.state == State::Ready).then(|| view.clone())
    })
    .await;
    println!("{:?}", kinds(&view));

    // The app is quit and started again: Vibe goes on with what it had.
    chat.leave().await;
    drop(vibe);
    let saved = place.read().unwrap();
    println!("kept: {:?}", shelf(home.path()).storage());
    let mut vibe = start(home.path(), serve_model().await);
    let (input, output) = (vibe.stdin.take().unwrap(), vibe.stdout.take().unwrap());
    let began = Instant::now();
    let chat = open_on(
        &library,
        patience,
        input,
        output,
        folder,
        saved,
        Some(place),
    )
    .await;
    becomes(&chat, State::Ready).await;
    println!("went on in {:?}", began.elapsed());
    chat.send(
        program("return await TOOLS.notabene_create_task({ title: 'The next day' });"),
        About::default(),
    )
    .unwrap();
    let card = until(&chat, open_card).await;
    assert!(chat.answer(&card, Decision::Once));
    let view = becomes(&chat, State::Ready).await;
    println!("{:?}", kinds(&view));
    let forgot = |line: &Line| {
        matches!(
            &line.body,
            Body::Notice {
                notice: Notice::Forgotten,
                ..
            }
        )
    };
    assert!(!view.lines.iter().any(forgot));
    chat.leave().await;
}
