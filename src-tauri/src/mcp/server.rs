//! Lifecycle of the embedded loopback MCP server.
//!
//! Binds `127.0.0.1` only (default port 22600, scanning up on conflict) and
//! requires the pairing token as a Bearer header on every request. The rmcp
//! transport additionally enforces loopback `Host` values, which shuts the door
//! on DNS rebinding at the protocol level.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::tower::{
    StreamableHttpServerConfig, StreamableHttpService,
};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tokio_util::sync::CancellationToken;

use super::bridge::McpBridge;
use super::tools::NotaBeneMcpServer;
use crate::agents::Groups;

/// How many ports above the preferred one to try before giving up.
const PORT_SCAN_RANGE: u16 = 10;
/// A student can leave an agent connected across a whole study session; rmcp's
/// five-minute default would collect it mid-task.
const SESSION_KEEP_ALIVE: Duration = Duration::from_secs(24 * 60 * 60);

/// Enough for a long note with its drawings, as JSON. rmcp reads a body to its
/// end with no limit of its own, and everything past here is parsed twice more.
const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;

const SESSION: &str = "mcp-session-id";

pub struct ServerHandle {
    pub port: u16,
    cancel: CancellationToken,
    running: Arc<AtomicBool>,
    error: Arc<Mutex<Option<String>>>,
}

impl ServerHandle {
    pub fn shutdown(&self) {
        self.cancel.cancel();
    }

    pub fn status(&self) -> (bool, Option<String>) {
        (
            self.running.load(Ordering::Relaxed),
            self.error
                .lock()
                .expect("mcp server error lock poisoned")
                .clone(),
        )
    }
}

fn has_expected_bearer(headers: &axum::http::HeaderMap, expected: &str) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|token| {
            let actual = Sha256::digest(token.as_bytes());
            let expected = Sha256::digest(expected.as_bytes());
            actual
                .iter()
                .zip(expected.iter())
                .fold(0u8, |difference, (left, right)| difference | (left ^ right))
                == 0
        })
}

/// What a request must show to come in, and whether anyone still may.
struct Door {
    token: String,
    /// Engines that run for a chat, and may not come in this way: here nobody
    /// is asked, and nothing is out of scope. One may still know of it, from
    /// settings written when 2.0 connected it.
    chats: Option<Groups>,
    closed: CancellationToken,
}

async fn require_bearer(
    State(door): State<Arc<Door>>,
    request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    // A connection kept alive past the shutdown is refused like a stranger's.
    let authorized =
        !door.closed.is_cancelled() && has_expected_bearer(request.headers(), &door.token);
    if authorized {
        // Later requests name the session that this one opens.
        if let (Some(chats), None) = (&door.chats, request.headers().get(SESSION)) {
            let caller = request.extensions().get::<ConnectInfo<SocketAddr>>();
            if let Some(ConnectInfo(caller)) = caller {
                if chats.holds(caller.port()).await {
                    return Err(StatusCode::FORBIDDEN);
                }
            }
        }
        let (parts, body) = request.into_parts();
        let body = read_bounded(body, MAX_REQUEST_BYTES).await?;
        Ok(next.run(Request::from_parts(parts, body)).await)
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

/// The whole body, or a refusal as soon as it passes `limit`. After the token is
/// checked, so nobody unpaired can make the app hold even this much.
async fn read_bounded(body: Body, limit: usize) -> Result<Body, StatusCode> {
    axum::body::to_bytes(body, limit)
        .await
        .map(Body::from)
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)
}

fn emit_status(app: &AppHandle, running: bool, port: Option<u16>, error: Option<String>) {
    let _ = app.emit_to(
        "main",
        "notabene-mcp-status",
        serde_json::json!({ "running": running, "port": port, "error": error }),
    );
}

/// Bind the loopback listener and spawn the HTTP server task.
pub async fn start_server(
    app: AppHandle,
    bridge: Arc<McpBridge>,
    token: String,
    preferred_port: u16,
    can_write: bool,
) -> Result<ServerHandle, String> {
    let mut bound = None;
    for port in preferred_port..=preferred_port.saturating_add(PORT_SCAN_RANGE) {
        match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => {
                bound = Some((listener, port));
                break;
            }
            Err(_) => continue,
        }
    }
    let (listener, port) = bound.ok_or_else(|| {
        format!(
            "no free loopback port between {preferred_port} and {}",
            preferred_port.saturating_add(PORT_SCAN_RANGE)
        )
    })?;

    let reader = app.state::<super::native::Reader>().inner().clone();
    let task_app = app.clone();
    let handle = serve(
        listener,
        token,
        Some(crate::agents::groups(&app)),
        move || NotaBeneMcpServer::new(bridge.clone(), reader.clone(), can_write),
        move |message| emit_status(&task_app, false, None, message),
    )?;
    emit_status(&app, true, Some(port), None);
    Ok(handle)
}

/// Serve one chat's tools on a port of its own. Says nothing to the window:
/// the status shown in Settings is the external server's.
pub(crate) async fn start_private<S>(
    token: String,
    tools: impl Fn() -> S + Send + Sync + 'static,
) -> Result<ServerHandle, String>
where
    S: rmcp::ServerHandler + Send + 'static,
{
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|error| error.to_string())?;
    serve(listener, token, None, tools, |_| ())
}

/// `tools` makes the handler for each MCP session a client opens.
pub(super) fn serve<S>(
    listener: tokio::net::TcpListener,
    token: String,
    chats: Option<Groups>,
    tools: impl Fn() -> S + Send + Sync + 'static,
    ended: impl FnOnce(Option<String>) + Send + 'static,
) -> Result<ServerHandle, String>
where
    S: rmcp::ServerHandler + Send + 'static,
{
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let cancel = CancellationToken::new();
    let config = StreamableHttpServerConfig::default()
        .with_cancellation_token(cancel.clone())
        // Keep this explicit instead of relying on rmcp's secure default: the
        // accepted authorities are part of NotaBene's threat model and should
        // remain visible when the dependency changes.
        .with_allowed_hosts([
            "127.0.0.1".to_string(),
            "localhost".to_string(),
            format!("127.0.0.1:{port}"),
            format!("localhost:{port}"),
        ]);
    let mut session_manager = LocalSessionManager::default();
    session_manager.session_config.keep_alive = Some(SESSION_KEEP_ALIVE);
    let service =
        StreamableHttpService::new(move || Ok(tools()), Arc::new(session_manager), config);
    let door = Arc::new(Door {
        token,
        chats,
        closed: cancel.clone(),
    });
    let router = axum::Router::new()
        .nest_service("/mcp", service)
        .layer(axum::middleware::from_fn_with_state(door, require_bearer))
        .into_make_service_with_connect_info::<SocketAddr>();

    let shutdown = cancel.clone();
    let running = Arc::new(AtomicBool::new(true));
    let task_running = running.clone();
    let error = Arc::new(Mutex::new(None));
    let task_error = error.clone();
    tauri::async_runtime::spawn(async move {
        let served = axum::serve(listener, router)
            .with_graceful_shutdown(async move { shutdown.cancelled().await })
            .await;
        task_running.store(false, Ordering::Relaxed);
        let message = served.err().map(|err| err.to_string());
        *task_error.lock().expect("mcp server error lock poisoned") = message.clone();
        ended(message);
    });

    Ok(ServerHandle {
        port,
        cancel,
        running,
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, HeaderMap, HeaderValue};

    #[test]
    fn bearer_token_is_required_and_must_match_exactly() {
        let mut headers = HeaderMap::new();
        assert!(!has_expected_bearer(&headers, "correct-token"));

        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer wrong-token"),
        );
        assert!(!has_expected_bearer(&headers, "correct-token"));

        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer correct-token"),
        );
        assert!(has_expected_bearer(&headers, "correct-token"));
    }

    #[tokio::test]
    async fn a_request_body_past_the_limit_is_refused() {
        assert!(read_bounded(Body::from(vec![b'x'; 16]), 16).await.is_ok());
        let refused = read_bounded(Body::from(vec![b'x'; 17]), 16).await;
        assert_eq!(
            refused.err(),
            Some(axum::http::StatusCode::PAYLOAD_TOO_LARGE)
        );
    }

    /// An engine may know of this server from its own settings. It is refused
    /// for as long as it works for a chat, also through a program it starts.
    #[tokio::test]
    async fn a_program_of_a_chat_is_refused_here() {
        use std::io::Write;
        use std::os::unix::process::CommandExt;
        use std::process::{Command, Stdio};

        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("library.sqlite");
        let reader = crate::mcp::native::Reader {
            store: crate::db::Store::open(&path, Default::default()).unwrap(),
            documents: None,
            similarity: false,
        };
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let chats = Groups::default();
        let tools = move || {
            let bridge = Arc::new(McpBridge::detached());
            NotaBeneMcpServer::new(bridge, reader.clone(), true)
        };
        let server = serve(listener, "token".into(), Some(chats.clone()), tools, |_| ()).unwrap();
        let hello = r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"x","version":"1"}}}"#;
        let curl = format!(
            "curl -s -m 20 -o /dev/null -w '%{{http_code}}' -H 'Authorization: Bearer token' \
             -H 'Accept: application/json, text/event-stream' -H 'Content-Type: application/json' \
             -d '{hello}' http://127.0.0.1:{}/mcp",
            server.port
        );
        // The last one has a group of its own, as Codex gives what it starts.
        let alone = format!("set -m; {curl} & wait");
        for (script, of_a_chat, expected) in [
            (&curl, false, "200"),
            (&curl, true, "403"),
            (&alone, true, "403"),
        ] {
            let mut program = Command::new("/bin/sh")
                .args(["-c", &format!("read go; {script}")])
                .process_group(0)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            // Another chat's engine runs in any case.
            chats.add(if of_a_chat { program.id() } else { 999_999 });
            program.stdin.take().unwrap().write_all(b"go\n").unwrap();
            let done = tokio::task::spawn_blocking(move || program.wait_with_output());
            let said = done.await.unwrap().unwrap().stdout;
            assert_eq!(String::from_utf8_lossy(&said), expected, "{script}");
        }
    }
}
