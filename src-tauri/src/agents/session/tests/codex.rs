//! The real Codex in a chat. Its model is a script on this Mac and its home a
//! throwaway folder, so no account is used and nothing is spent:
//! `cargo test --lib real_codex -- --ignored --nocapture`.
use std::process::Stdio;

use axum::response::{IntoResponse, Response};

use super::*;
use crate::agents::discover;

/// A model that makes the calls written in the prompt between `<<<` and `>>>`,
/// one list after the other, then says that it is done.
async fn model(body: String) -> Response {
    let body: Value = serde_json::from_str(&body).unwrap();
    let input = body["input"].as_array().unwrap();
    let words = |item: &Value| -> String {
        let parts = item["content"].as_array().into_iter().flatten();
        parts.filter_map(|part| part["text"].as_str()).collect()
    };
    let asked = input.iter().rposition(|item| item["role"] == "user");
    let (after, text) = asked.map_or((input.len(), String::new()), |at| (at, words(&input[at])));
    let outputs: Vec<&Value> = input[after..]
        .iter()
        .filter(|item| {
            item["type"]
                .as_str()
                .is_some_and(|kind| kind.ends_with("_output"))
        })
        .collect();
    for output in &outputs {
        println!(
            "   the model was told: {}",
            output["output"]
                .to_string()
                .chars()
                .take(300)
                .collect::<String>()
        );
    }
    let rounds: Vec<Vec<Value>> = text
        .split_once("<<<")
        .and_then(|(_, rest)| rest.split_once(">>>"))
        .map(|(script, _)| serde_json::from_str(script).unwrap())
        .unwrap_or_default();
    let mut before = 0;
    let round = rounds.into_iter().find(|round| {
        let now = before == outputs.len();
        before += round.len();
        now
    });
    let items = match round {
        Some(calls) => calls
            .into_iter()
            .map(|call| {
                // The programs that real models write.
                if let Some(program) = call["program"].as_str() {
                    return json!({"type":"custom_tool_call","name":"exec","input":program,
                        "call_id":format!("call{:08x}", rand::random::<u32>())});
                }
                let mut item = json!({"type":"function_call","name":call["tool"],
                    "call_id":format!("call{:08x}", rand::random::<u32>()),
                    "arguments":call["args"].to_string()});
                if call["of"].is_string() {
                    item["namespace"] = call["of"].clone();
                }
                item
            })
            .collect(),
        None => vec![json!({"type":"message","role":"assistant","id":"m",
            "content":[{"type":"output_text","text":"Done."}]})],
    };
    let mut events = vec![json!({"type":"response.created","response":{"id":"r"}})];
    for item in items {
        events.push(json!({"type":"response.output_item.done","item":item}));
    }
    events.push(json!({"type":"response.completed","response":{"id":"r",
        "usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}));
    let said: String = events
        .iter()
        .map(|event| {
            format!(
                "event: {}\ndata: {event}\n\n",
                event["type"].as_str().unwrap()
            )
        })
        .collect();
    ([("content-type", "text/event-stream")], said).into_response()
}

async fn serve_model() -> u16 {
    let router = axum::Router::new()
        .route("/v1/responses", axum::routing::post(model))
        .layer(axum::extract::DefaultBodyLimit::disable());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, router).await });
    port
}

/// With no model it is the Codex of somebody who has not signed in.
fn start(home: &Path, folder: &Path, model: Option<(u16, &str)>) -> tokio::process::Child {
    let engine = engine("codex").unwrap();
    let places = discover::places();
    let program = discover::presence(engine, &places)
        .1
        .expect("Codex and its adapter are installed");
    if let Some((port, name)) = model {
        let config = format!(
            "model = \"{name}\"\nmodel_provider = \"fake\"\ncheck_for_update_on_startup = false\n\
             [analytics]\nenabled = false\n\
             [model_providers.fake]\nname = \"fake\"\nbase_url = \"http://127.0.0.1:{port}/v1\"\n\
             wire_api = \"responses\"\n"
        );
        std::fs::write(home.join("config.toml"), config).unwrap();
    }
    std::fs::create_dir_all(folder).unwrap();
    tokio::process::Command::new(program)
        .env_clear()
        .envs(discover::environment(engine, &places))
        .env("HOME", home)
        .env("CODEX_HOME", home)
        .current_dir(folder)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

/// Say yes to every card of ours, and no to Codex's own questions, until the
/// turn is over. Answers with the lines of the turn and the cards.
async fn turn(chat: &Chat, rounds: Value, about: About) -> (Vec<Value>, Vec<String>) {
    let from = chat.view().lines.len();
    chat.send(format!("<<<{rounds}>>>"), about).unwrap();
    let working = |view: &View| view.state == State::Working || view.lines.len() > from;
    until(chat, |view| working(view).then_some(())).await;
    let mut cards = Vec::new();
    loop {
        let next = until(chat, |view| match open_card(view) {
            Some(card) => Some(Some(card)),
            None => (view.state == State::Ready).then_some(None),
        })
        .await;
        let Some(card) = next else {
            break;
        };
        let ours = card.starts_with("change-");
        let decision = if ours { Decision::Once } else { Decision::No };
        assert!(chat.answer(&card, decision));
        until(chat, |view| {
            (open_card(view).as_ref() != Some(&card)).then_some(())
        })
        .await;
        cards.push(card);
    }
    let lines = chat.view().lines.into_iter().skip(from);
    let lines: Vec<Value> = lines
        .map(|line| serde_json::to_value(&line.body).unwrap())
        .collect();
    for line in &lines {
        println!(
            "   {}",
            line.to_string().chars().take(300).collect::<String>()
        );
    }
    (lines, cards)
}

fn ours(cards: &[String]) -> usize {
    let ours = cards.iter().filter(|card| card.starts_with("change-"));
    ours.count()
}

/// The jobs of plan §2.1: improve a passage, write from several notes, tidy up
/// and undo it, and come back the next day. Then what is Codex's own.
#[tokio::test]
#[ignore = "starts the Codex installed on this Mac"]
async fn real_codex_holds_a_conversation() {
    let library = library();
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("home");
    std::fs::create_dir_all(home.join("rules")).unwrap();
    let outside = root.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let allowed = outside.join("allowed").display().to_string();
    let rule = format!("prefix_rule(pattern=[\"touch\", \"{allowed}\"], decision=\"allow\")\n");
    std::fs::write(home.join("rules/default.rules"), rule).unwrap();
    let id = crate::agents::history::new_id();
    let place = shelf(root.path()).place(&id).unwrap();
    let folder = place.folder.clone();
    let port = serve_model().await;
    let mut codex = start(&home, &folder, Some((port, "scripted")));
    let (input, output) = (codex.stdin.take().unwrap(), codex.stdout.take().unwrap());
    let patience = engine("codex").unwrap().patience;
    let new = Saved::new(&id, "codex", "");
    let (at, kept) = (folder.clone(), Some(place.clone()));
    let chat = open_on(&library, patience, input, output, at, new, kept).await;
    becomes(&chat, State::Ready).await;
    let server = format!("mcp__{}", chat.access.alias);
    let call = |tool: &str, args: Value| json!({"of":server,"tool":format!("notabene_{tool}"),"args":args});
    let note = |id: &str| notes::get(&library.store, id).unwrap().unwrap();
    let run = || {
        let lines = chat.view().lines;
        lines.last().unwrap().run_id.clone().unwrap()
    };

    println!("-- improve this passage");
    let edit = json!({"noteId":"in","baseUpdatedAt":AT,"appendMarkdown":"Written by Codex"});
    let rounds = json!([
        [call("read_note", json!({"noteId":"in"}))],
        [call("update_note", edit)]
    ]);
    let (_, cards) = turn(&chat, rounds, about_in()).await;
    assert_eq!((ours(&cards), cards.len()), (1, 1), "only our own card");
    assert!(note("in").plain_text.contains("Written by Codex"));
    let undone = undo(&library, &chat, &run());
    chat.undone(&run(), Default::default(), undone);
    assert!(!note("in").plain_text.contains("Written by Codex"));

    println!("-- a sheet from two notes read at once");
    let sheet = json!({"title":"Revision","markdown":"From [[Entropy|in]]","courseId":"c-in"});
    let rounds = json!([
        [
            call("read_note", json!({"noteId":"in"})),
            call("read_note", json!({"noteId":"in2"}))
        ],
        [call("create_note", sheet)]
    ]);
    let (lines, cards) = turn(&chat, rounds, About::default()).await;
    assert_eq!((ours(&cards), cards.len()), (1, 1));
    assert_eq!(
        lines.iter().filter(|line| line["kind"] == "read").count(),
        2
    );
    assert!(lines.iter().any(|line| line["answer"] == "done"));

    println!("-- tidy up, and take it back");
    let (one, two) = (note("in"), note("in2"));
    let notes = json!([{"noteId":"in","baseUpdatedAt":one.updated_at},
        {"noteId":"in2","baseUpdatedAt":two.updated_at}]);
    let rounds = json!([[call("archive_notes", json!({"notes":notes}))]]);
    let (_, cards) = turn(&chat, rounds, About::default()).await;
    assert_eq!((ours(&cards), cards.len()), (1, 1), "one card for both");
    assert!(note("in").archived && note("in2").archived);
    let undone = undo(&library, &chat, &run());
    chat.undone(&run(), Default::default(), undone);
    assert!(!note("in").archived && !note("in2").archived);

    println!("-- outside the course");
    let rounds = json!([[call("read_note", json!({"noteId":"out"}))]]);
    let (lines, _) = turn(&chat, rounds, About::default()).await;
    assert!(!lines.iter().any(|line| line["kind"] == "read"));

    println!("-- its own shell");
    let wanted = outside.join("wanted");
    let shell = |path: &str| {
        json!([[{"tool":"exec_command","args":{"cmd":format!("touch {path}"),
        "sandbox_permissions":"require_escalated","justification":"Make a file?"}}]])
    };
    let rounds = shell(&wanted.display().to_string());
    let (lines, cards) = turn(&chat, rounds, About::default()).await;
    assert_eq!((ours(&cards), cards.len()), (0, 1));
    assert_eq!(lines.last().unwrap()["notice"], "refused");
    assert!(!wanted.exists());
    // What the student allowed in Codex for good is not asked about again.
    let (_, cards) = turn(&chat, shell(&allowed), About::default()).await;
    assert!(cards.is_empty() && Path::new(&allowed).exists());

    println!("-- stop");
    let rounds = json!([[call("create_task", json!({"title":"Never"}))]]);
    chat.send(format!("<<<{rounds}>>>"), About::default())
        .unwrap();
    until(&chat, open_card).await;
    let began = Instant::now();
    chat.stop();
    let view = becomes(&chat, State::Ready).await;
    println!("stopped in {:?}", began.elapsed());
    assert!(open_card(&view).is_none());
    assert_eq!(kinds(&view).last().unwrap(), "notice");

    println!("-- the next day, with an answer that comes late");
    chat.leave().await;
    drop(codex);
    let saved = place.read().unwrap();
    let mut codex = start(&home, &folder, Some((port, "scripted")));
    let (input, output) = (codex.stdin.take().unwrap(), codex.stdout.take().unwrap());
    let began = Instant::now();
    let patience = Patience::Call(Duration::from_secs(1));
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
    let from = chat.view().lines.len();
    let rounds = json!([[call("create_task", json!({"title":"The next day"}))]]);
    chat.send(format!("<<<{rounds}>>>"), About::default())
        .unwrap();
    let card = until(&chat, open_card).await;
    // Codex ends its turn, and the card stays.
    becomes(&chat, State::Ready).await;
    assert!(chat.answer(&card, Decision::Once));
    let told = |view: &View| {
        let lines = view.lines.iter().skip(from);
        let mut notices = lines.filter_map(|line| match &line.body {
            Body::Notice { notice, .. } => Some(*notice),
            _ => None,
        });
        let told = notices.next() == Some(Notice::Told);
        (told && view.state == State::Ready).then_some(())
    };
    until(&chat, told).await;

    println!("-- another model");
    let settings = || std::fs::read_to_string(home.join("config.toml")).unwrap();
    let before = settings();
    // The scripted one leaves the list once another is chosen.
    for kind in [Kind::Model, Kind::Effort] {
        let options = chat.view().options;
        let option = options.iter().find(|option| option.kind == kind).unwrap();
        let mut others = option.choices.iter();
        let other = others.find(|one| one.value != option.current).unwrap();
        let value = other.value.clone();
        println!("{kind:?}: {} to {value}", option.current);
        let wanted = value.clone();
        chat.choose(Pick { kind, value }).unwrap();
        until(&chat, |view| {
            let now = view.options.iter().find(|one| one.kind == kind)?;
            (now.current == wanted).then_some(())
        })
        .await;
    }
    assert_eq!(before, settings(), "the student's own settings stay");
    chat.leave().await;
}

#[tokio::test]
#[ignore = "starts the Codex installed on this Mac"]
async fn real_codex_says_when_nobody_is_signed_in() {
    let library = library();
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let folder = root.path().join("work");
    let mut codex = start(&home, &folder, None);
    let (input, output) = (codex.stdin.take().unwrap(), codex.stdout.take().unwrap());
    let patience = engine("codex").unwrap().patience;
    let new = Saved::new("chat-1", "codex", "");
    let chat = open_on(&library, patience, input, output, folder, new, None).await;
    let view = becomes(&chat, State::SignedOut).await;
    let ways: Vec<&str> = view.sign_in.iter().map(|way| way.id.as_str()).collect();
    assert_eq!(ways, ["chat-gpt"], "and not one that wants a key");
    chat.leave().await;
}

/// One small turn with a real model, on the account Codex is signed in to. It
/// costs usage, so it does nothing unless it is told the model and the effort:
/// `NB_PAID_CODEX=<model>,low cargo test --lib paid_codex -- --ignored --nocapture`.
#[tokio::test]
#[ignore = "spends usage on a real account"]
async fn paid_codex_adds_a_line() {
    let Ok(wanted) = std::env::var("NB_PAID_CODEX") else {
        return;
    };
    let (model, effort) = wanted.split_once(',').expect("a model and an effort");
    let library = library();
    let root = tempfile::tempdir().unwrap();
    let codex = engine("codex").unwrap();
    let places = discover::places();
    let program = discover::presence(codex, &places).1.unwrap();
    let (process, input, output) = Process::start(
        codex,
        &program,
        &places,
        root.path().join("work"),
        true,
        &Default::default(),
    )
    .unwrap();
    let new = Saved::new("chat-1", "codex", "");
    let folder = process.folder.clone();
    let chat = open_on(&library, codex.patience, input, output, folder, new, None).await;
    becomes(&chat, State::Ready).await;
    for (kind, value) in [(Kind::Model, model), (Kind::Effort, effort)] {
        let on = |view: &View| {
            let now = view.options.iter().find(|one| one.kind == kind);
            now.is_some_and(|one| one.current == value)
        };
        if !on(&chat.view()) {
            let value = value.to_owned();
            let options = chat.view().options;
            let option = options.iter().find(|one| one.kind == kind).unwrap();
            let offered: Vec<&str> = option.choices.iter().map(|one| &*one.value).collect();
            assert!(
                offered.contains(&&*value),
                "{value} is not one of {offered:?}"
            );
            chat.choose(Pick { kind, value }).unwrap();
            until(&chat, |view| on(view).then_some(())).await;
        }
    }
    let words = "Add this sentence at the end of my open note, and nothing else: Entropy never decreases in an isolated system.";
    let began = Instant::now();
    chat.send(words.into(), about_in()).unwrap();
    let card = until(&chat, open_card).await;
    println!("asked after {:?}", began.elapsed());
    assert!(card.starts_with("change-"), "only our own card: {card}");
    assert!(chat.answer(&card, Decision::Once));
    let view = becomes(&chat, State::Ready).await;
    println!("done after {:?}", began.elapsed());
    for line in &view.lines {
        println!("   {}", serde_json::to_string(&line.body).unwrap());
    }
    let note = notes::get(&library.store, "in").unwrap().unwrap();
    assert!(note.plain_text.contains("isolated system"));
    let run = view.lines[0].run_id.clone().unwrap();
    undo(&library, &chat, &run);
    let note = notes::get(&library.store, "in").unwrap().unwrap();
    assert!(!note.plain_text.contains("isolated system"));
    chat.leave().await;
    drop(process);
}

/// Models that Codex knows write programs which call the tools, several at
/// once if they like.
#[tokio::test]
#[ignore = "starts the Codex installed on this Mac"]
async fn real_codex_runs_programs() {
    let library = library();
    let root = tempfile::tempdir().unwrap();
    let home = root.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let folder = root.path().join("work");
    let port = serve_model().await;
    let mut codex = start(&home, &folder, Some((port, "gpt-6-luna")));
    let (input, output) = (codex.stdin.take().unwrap(), codex.stdout.take().unwrap());
    let patience = engine("codex").unwrap().patience;
    let new = Saved::new("chat-1", "codex", "");
    let chat = open_on(&library, patience, input, output, folder, new, None).await;
    becomes(&chat, State::Ready).await;
    let program = |code: &str| {
        let tools = format!("tools.mcp__{}__notabene_", chat.access.alias);
        json!([[{"program": code.replace("TOOLS_", &tools)}]])
    };

    let all = "text(await Promise.all([TOOLS_read_note({noteId:'in'}), TOOLS_read_note({noteId:'in2'}), \
        TOOLS_create_task({title:'One'}), TOOLS_create_task({title:'Two'}), TOOLS_create_task({title:'Three'})]))";
    let (_, cards) = turn(&chat, program(all), About::default()).await;
    assert_eq!((ours(&cards), cards.len()), (3, 3));

    // A card left open past the time a program is given: Codex ends its turn,
    // and is told afterwards.
    let slow = "// @exec: {\"yield_time_ms\": 1000}\ntext(await TOOLS_create_task({title:'Slow'}))";
    chat.send(format!("<<<{}>>>", program(slow)), About::default())
        .unwrap();
    let card = until(&chat, open_card).await;
    becomes(&chat, State::Ready).await;
    assert!(chat.answer(&card, Decision::Once));
    until(&chat, |view| {
        view.lines
            .iter()
            .any(|line| {
                matches!(
                    line.body,
                    Body::Notice {
                        notice: Notice::Told,
                        ..
                    }
                )
            })
            .then_some(())
    })
    .await;
    becomes(&chat, State::Ready).await;
    chat.leave().await;
}
