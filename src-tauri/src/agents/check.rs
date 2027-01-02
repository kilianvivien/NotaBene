//! Asking an engine whether it is ready: the ACP handshake and an empty
//! session, with no prompt and no access to NotaBene's tools. Protocol types
//! stay inside this file, so a later ACP version touches little else.
use std::path::PathBuf;
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::schema::{
    DeleteSessionRequest, InitializeRequest, NewSessionRequest,
};
use agent_client_protocol::v1::ConnectionTo;
use agent_client_protocol::{Agent, Client, ConnectTo, Lines};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_util::codec::{FramedRead, FramedWrite, LinesCodec, LinesCodecError};

use super::registry::Engine;

/// Vibe needed ten seconds on the owner's Mac the first time.
pub(super) const START: Duration = Duration::from_secs(60);
const DELETE: Duration = Duration::from_secs(3);
/// One message is one line. Anything longer ends the connection.
const LONGEST_LINE: usize = 32 * 1024 * 1024;
pub(super) const SIGNED_OUT: i32 = -32000;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpCheck {
    pub signed_in: bool,
    pub version: Option<String>,
    pub images: bool,
    pub resume: bool,
}

fn broken(error: LinesCodecError) -> std::io::Error {
    match error {
        LinesCodecError::Io(error) => error,
        other => std::io::Error::new(std::io::ErrorKind::InvalidData, other),
    }
}

/// One JSON message per line, as ACP speaks over standard input and output.
pub(super) fn transport(
    input: impl AsyncWrite + Send + Unpin + 'static,
    output: impl AsyncRead + Send + Unpin + 'static,
) -> impl ConnectTo<Client> {
    let codec = || LinesCodec::new_with_max_length(LONGEST_LINE);
    Lines::new(
        SinkExt::<String>::sink_map_err(FramedWrite::new(input, codec()), broken),
        FramedRead::new(output, codec()).map(|line| line.map_err(broken)),
    )
}

/// Whether the session can be put in the mode in which the engine asks
/// before using its own tools. Engines offer modes in two places.
pub(super) fn can_ask(listed: &Value, mode: &str) -> bool {
    let in_modes = listed["modes"]["availableModes"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|entry| entry["id"] == mode);
    let in_options = listed["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|option| option["category"] == "mode")
        .flat_map(|option| option["options"].as_array().into_iter().flatten())
        .any(|entry| entry["value"] == mode);
    in_modes || in_options
}

pub async fn check(
    engine: &'static Engine,
    input: impl AsyncWrite + Send + Unpin + 'static,
    output: impl AsyncRead + Send + Unpin + 'static,
    folder: PathBuf,
) -> Result<AcpCheck, &'static str> {
    check_within(engine, input, output, folder, START).await
}

async fn check_within(
    engine: &'static Engine,
    input: impl AsyncWrite + Send + Unpin + 'static,
    output: impl AsyncRead + Send + Unpin + 'static,
    folder: PathBuf,
    limit: Duration,
) -> Result<AcpCheck, &'static str> {
    let transport = transport(input, output);
    let talk = Client.v1().name("notabene").connect_with(
        transport,
        async move |agent: ConnectionTo<Agent>| {
            let hello = agent
                .send_request(InitializeRequest::new(ProtocolVersion::V1))
                .block_task()
                .await?;
            if hello.protocol_version != ProtocolVersion::V1 {
                return Ok(Err("ACP_UNSUPPORTED_VERSION"));
            }
            let can = &hello.agent_capabilities;
            if !can.mcp_capabilities.http {
                return Ok(Err("ACP_NO_HTTP_MCP"));
            }
            let mut found = AcpCheck {
                signed_in: true,
                version: hello.agent_info.as_ref().map(|info| info.version.clone()),
                images: can.prompt_capabilities.image,
                resume: can.load_session,
            };
            let opened = agent
                .send_request(NewSessionRequest::new(folder))
                .block_task()
                .await;
            let session = match opened {
                Ok(session) => session,
                Err(error) if i32::from(error.code) == SIGNED_OUT => {
                    found.signed_in = false;
                    return Ok(Ok(found));
                }
                Err(error) => return Err(error),
            };
            // An engine that cannot be told to ask is not offered.
            let asks = can_ask(
                &serde_json::to_value(&session).unwrap_or_default(),
                engine.ask_mode,
            );
            if can.session_capabilities.delete.is_some() {
                // Leave no empty conversation in the engine's own history.
                let request = agent.send_request(DeleteSessionRequest::new(session.session_id));
                let _ = tokio::time::timeout(DELETE, request.block_task()).await;
            }
            Ok(if asks {
                Ok(found)
            } else {
                Err("ACP_CANNOT_ASK")
            })
        },
    );
    match tokio::time::timeout(limit, talk).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("ACP_CRASHED"),
        Err(_) => Err("ACP_TIMEOUT"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::registry::engine;
    use serde_json::json;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// Play an engine: `answer` gives each request's `result` or `error`, or
    /// `None` to end the process there. Returns what the check said and the
    /// methods the engine was asked for.
    async fn against(
        answer: impl Fn(&str) -> Option<Value> + Send + 'static,
    ) -> (Result<AcpCheck, &'static str>, Vec<String>) {
        let (ours, theirs) = tokio::io::duplex(64 * 1024);
        let (output, input) = tokio::io::split(ours);
        let engine_side = tokio::spawn(async move {
            let (read, mut write) = tokio::io::split(theirs);
            let mut lines = BufReader::new(read).lines();
            let mut asked = Vec::new();
            while let Ok(Some(line)) = lines.next_line().await {
                let message: Value = serde_json::from_str(&line).unwrap();
                let Some(method) = message["method"].as_str() else {
                    continue;
                };
                asked.push(method.to_string());
                let Some(mut reply) = answer(method) else {
                    break;
                };
                reply["jsonrpc"] = json!("2.0");
                reply["id"] = message["id"].clone();
                write
                    .write_all(format!("{reply}\n").as_bytes())
                    .await
                    .unwrap();
            }
            asked
        });
        let limit = Duration::from_secs(5);
        let vibe = engine("vibe").unwrap();
        let result = check_within(vibe, input, output, "/tmp".into(), limit).await;
        (result, engine_side.await.unwrap())
    }

    fn hello(version: u16, http: bool) -> Value {
        json!({"result": {
            "protocolVersion": version,
            "agentCapabilities": {
                "loadSession": true,
                "promptCapabilities": {"image": true},
                "mcpCapabilities": {"http": http},
                "sessionCapabilities": {"delete": {}},
            },
            "agentInfo": {"name": "stand-in", "version": "3.2.10"},
        }})
    }

    fn session(mode: &str) -> Value {
        json!({"result": {"sessionId": "one", "modes": {
            "currentModeId": "accept-edits",
            "availableModes": [
                {"id": "accept-edits", "name": "Accept Edits"},
                {"id": mode, "name": "Another"},
            ],
        }}})
    }

    #[tokio::test]
    async fn a_ready_engine_is_described_and_never_prompted() {
        let (result, asked) = against(|method| {
            Some(match method {
                "initialize" => hello(1, true),
                "session/new" => session("ask"),
                _ => json!({"result": {}}),
            })
        })
        .await;
        assert_eq!(
            result,
            Ok(AcpCheck {
                signed_in: true,
                version: Some("3.2.10".into()),
                images: true,
                resume: true,
            })
        );
        assert_eq!(asked, ["initialize", "session/new", "session/delete"]);
    }

    #[tokio::test]
    async fn signed_out_is_a_state_and_not_a_failure() {
        let (result, _) = against(|method| {
            Some(match method {
                "initialize" => hello(1, true),
                _ => json!({"error": {"code": -32000, "message": "Authentication required"}}),
            })
        })
        .await;
        assert!(!result.unwrap().signed_in);
    }

    #[tokio::test]
    async fn an_engine_that_cannot_work_here_says_why() {
        let (result, _) = against(|_| Some(hello(1, false))).await;
        assert_eq!(result, Err("ACP_NO_HTTP_MCP"));
        let (result, _) = against(|method| {
            Some(match method {
                "initialize" => hello(1, true),
                "session/new" => session("auto-approve"),
                _ => json!({"result": {}}),
            })
        })
        .await;
        assert_eq!(result, Err("ACP_CANNOT_ASK"));
    }

    #[tokio::test]
    async fn an_engine_that_ends_early_has_crashed() {
        let (result, _) = against(|method| (method == "initialize").then(|| hello(1, true))).await;
        assert_eq!(result, Err("ACP_CRASHED"));
    }

    /// The installed programs, under the student's own account. No prompt is
    /// sent, so nothing is spent: `cargo test --lib real_engines -- --ignored
    /// --nocapture`.
    #[tokio::test]
    #[ignore = "starts the engines installed on this Mac"]
    async fn real_engines_answer() {
        use crate::agents::{discover, process, registry::ENGINES};
        let root = tempfile::tempdir().unwrap();
        let places = discover::places();
        let groups = process::Groups::default();
        for engine in &ENGINES {
            let Some(program) = discover::presence(engine, &places).1 else {
                println!("{}: not installed", engine.name);
                continue;
            };
            let folder = root.path().join(engine.id);
            let (process, input, output) =
                process::Process::start(engine, &program, &places, folder, false, &groups).unwrap();
            let began = std::time::Instant::now();
            let result = check(engine, input, output, process.folder.clone()).await;
            println!("{}: {result:?} in {:?}", engine.name, began.elapsed());
            assert!(result.is_ok());
        }
    }
}
