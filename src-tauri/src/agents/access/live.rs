//! The real Vibe against a chat's way in. Its model is a script on this Mac,
//! its settings a throwaway folder and its key a made-up one, so no account is
//! used and nothing is spent:
//! `cargo test --lib real_vibe -- --ignored --nocapture`.
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::schema::{
    ContentBlock, HttpHeader, InitializeRequest, McpServer, McpServerHttp, NewSessionRequest,
    PermissionOptionKind, PromptRequest, RequestPermissionOutcome, RequestPermissionRequest,
    RequestPermissionResponse, SelectedPermissionOutcome, SetSessionConfigOptionRequest,
    TextContent,
};
use agent_client_protocol::v1::ConnectionTo;
use agent_client_protocol::{Agent, Client, Lines};
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_util::codec::{FramedRead, FramedWrite, LinesCodec};

use super::tests::{library, open_for};
use super::*;
use crate::agents::{discover, registry};
use crate::db::{notes, tasks};

/// A model that runs the program written in the prompt between `<<<` and
/// `>>>`, then repeats what came of it.
async fn model(body: String) -> Response {
    let body: Value = serde_json::from_str(&body).unwrap();
    let last = body["messages"].as_array().unwrap().last().unwrap().clone();
    let text = match &last["content"] {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|part| part["text"].as_str())
            .collect(),
        _ => String::new(),
    };
    let chunk = |delta: Value, finish: Value| {
        let chunk = json!({"id":"x","object":"chat.completion.chunk","created":1,"model":"scripted",
            "choices":[{"index":0,"delta":delta,"finish_reason":finish}],
            "usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}});
        format!("data: {chunk}\n\n")
    };
    let program = text
        .split_once("<<<")
        .and_then(|(_, rest)| rest.split_once(">>>"));
    let answer = match program {
        Some((program, _)) if last["role"] != "tool" => {
            let arguments = json!({"code": format!("async function main() {{ {program} }}")});
            let call = json!({"index":0,"id":format!("call{:08x}", rand::random::<u32>()),"type":"function",
                "function":{"name":"run_typescript","arguments":arguments.to_string()}});
            chunk(
                json!({"role":"assistant","content":"","tool_calls":[call]}),
                json!("tool_calls"),
            )
        }
        _ => {
            println!(
                "   the model was told: {}",
                text.chars().take(300).collect::<String>()
            );
            chunk(json!({"role":"assistant","content":"Done."}), Value::Null)
                + &chunk(json!({}), json!("stop"))
        }
    };
    (
        [("content-type", "text/event-stream")],
        answer + "data: [DONE]\n\n",
    )
        .into_response()
}

pub(in crate::agents) async fn serve_model() -> u16 {
    let router = axum::Router::new()
        .route("/v1/chat/completions", axum::routing::post(model))
        .layer(axum::extract::DefaultBodyLimit::disable());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, router).await });
    port
}

pub(in crate::agents) fn start(home: &Path, model: u16) -> tokio::process::Child {
    let engine = registry::engine("vibe").unwrap();
    let places = discover::places();
    let program = discover::presence(engine, &places)
        .1
        .expect("Vibe is installed");
    std::fs::write(
        home.join("config.toml"),
        format!(
            "active_model = \"scripted\"\nenable_telemetry = false\nenable_update_checks = false\n\
             [[providers]]\nname = \"fake\"\napi_base = \"http://127.0.0.1:{model}/v1\"\n\
             api_key_env_var = \"FAKE_KEY\"\napi_style = \"openai\"\nbackend = \"generic\"\n\
             [[models]]\nname = \"scripted\"\nprovider = \"fake\"\nalias = \"scripted\"\n"
        ),
    )
    .unwrap();
    tokio::process::Command::new(program)
        .env_clear()
        .envs(discover::environment(engine, &places))
        .env("HOME", home)
        .env("VIBE_HOME", home)
        .env("FAKE_KEY", "not-a-key")
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

#[tokio::test]
#[ignore = "starts the Vibe installed on this Mac"]
async fn real_vibe_reads_and_writes_within_the_scope() {
    let library = library();
    let scope = Scope::Course {
        course_id: "c-in".into(),
    };
    let rules = Rules {
        read_only: false,
        may_spend: false,
    };
    let (access, mut events) = open_for(
        &library,
        scope,
        rules,
        registry::engine("vibe").unwrap().patience,
    )
    .await;
    let access = Arc::new(access);
    // The student, who says yes to everything.
    let student = access.clone();
    let cards = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = cards.clone();
    tokio::spawn(async move {
        while let Some(event) = events.recv().await {
            if let Event::Asked(card) = event {
                println!("   card: {} {:?}", card.tool, card.change.hunks);
                seen.lock().unwrap().push(card.tool.clone());
                student.answer(&card.id, Decision::Once);
            }
        }
    });

    let home = tempfile::tempdir().unwrap();
    let mut vibe = start(home.path(), serve_model().await);
    let codec = || LinesCodec::new_with_max_length(32 * 1024 * 1024);
    let (input, output) = (vibe.stdin.take().unwrap(), vibe.stdout.take().unwrap());
    let transport = Lines::new(
        SinkExt::<String>::sink_map_err(FramedWrite::new(input, codec()), std::io::Error::other),
        FramedRead::new(output, codec()).map(|line| line.map_err(std::io::Error::other)),
    );
    let server = McpServer::Http(
        McpServerHttp::new(access.alias.clone(), access.url.clone()).headers(vec![
            HttpHeader::new("Authorization", format!("Bearer {}", access.token)),
        ]),
    );
    let tools = format!("tools.mcp_{}", access.alias);
    let at = "2026-12-15T12:00:00.000Z";
    let steps = [
        format!("return await {tools}.notabene_read_note({{ noteId: 'in', format: 'markdown' }});"),
        format!("return await {tools}.notabene_read_note({{ noteId: 'out', format: 'markdown' }});"),
        format!("return await {tools}.notabene_update_note({{ noteId: 'in', baseUpdatedAt: '{at}', appendMarkdown: 'Written by Vibe' }});"),
        format!("await {tools}.notabene_create_task({{ title: 'From Vibe' }}); return await {tools}.notabene_list_tasks({{}});"),
    ];
    let folder = home.path().to_path_buf();
    let alias = access.alias.clone();
    let talk = Client
        .v1()
        .name("notabene")
        .on_receive_request(
            async move |request: RequestPermissionRequest, responder, _| {
                // Vibe asks as well. Only what is ours gets a yes.
                let raw = serde_json::to_string(&request).unwrap();
                println!(
                    "   vibe asks: {}",
                    raw.chars().take(220).collect::<String>()
                );
                let wanted = if raw.contains(&alias) {
                    PermissionOptionKind::AllowOnce
                } else {
                    PermissionOptionKind::RejectOnce
                };
                let option = request.options.iter().find(|option| option.kind == wanted);
                let answer = option.map_or(RequestPermissionOutcome::Cancelled, |option| {
                    RequestPermissionOutcome::Selected(SelectedPermissionOutcome::new(
                        option.option_id.clone(),
                    ))
                });
                responder.respond(RequestPermissionResponse::new(answer))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(transport, async move |vibe: ConnectionTo<Agent>| {
            vibe.send_request(InitializeRequest::new(ProtocolVersion::V1))
                .block_task()
                .await?;
            let session = vibe
                .send_request(NewSessionRequest::new(folder).mcp_servers(vec![server]))
                .block_task()
                .await?
                .session_id;
            vibe.send_request(SetSessionConfigOptionRequest::new(
                session.clone(),
                "mode",
                "ask",
            ))
            .block_task()
            .await?;
            for step in steps {
                println!("-> {step}");
                let prompt = ContentBlock::Text(TextContent::new(format!("<<<{step}>>>")));
                vibe.send_request(PromptRequest::new(session.clone(), vec![prompt]))
                    .block_task()
                    .await?;
            }
            Ok(())
        });
    tokio::time::timeout(Duration::from_secs(80), talk)
        .await
        .expect("Vibe finishes in time")
        .unwrap();

    let note = notes::get(&library.store, "in").unwrap().unwrap();
    assert!(note.doc.to_string().contains("Written by Vibe"));
    let made = tasks::list(&library.store, &Default::default()).unwrap();
    assert_eq!(
        made.iter().filter(|task| task.title == "From Vibe").count(),
        1
    );
    assert_eq!(*cards.lock().unwrap(), ["update_note", "create_task"]);
}
