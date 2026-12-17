//! Lifecycle of the embedded loopback MCP server.
//!
//! Binds `127.0.0.1` only (default port 22600, scanning up on conflict) and
//! requires the pairing token as a Bearer header on every request. The rmcp
//! transport additionally enforces loopback `Host` values, which shuts the door
//! on DNS rebinding at the protocol level.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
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

/// How many ports above the preferred one to try before giving up.
const PORT_SCAN_RANGE: u16 = 10;
/// A student can leave an agent connected across a whole study session; rmcp's
/// five-minute default would collect it mid-task.
const SESSION_KEEP_ALIVE: Duration = Duration::from_secs(24 * 60 * 60);

/// Enough for a long note with its drawings, as JSON. rmcp reads a body to its
/// end with no limit of its own, and everything past here is parsed twice more.
const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;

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

async fn require_bearer(
    State(expected): State<Arc<String>>,
    request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let authorized = has_expected_bearer(request.headers(), expected.as_str());
    if authorized {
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
    let reader = super::native::Reader {
        store: app.state::<crate::db::Store>().inner().clone(),
        documents: Some(super::native::Documents::new(
            app.state::<crate::db::location::LibraryAccess>()
                .assets_path(),
            app.state::<crate::document_import::DocumentJobs>()
                .inner()
                .clone(),
        )),
        similarity: true,
    };
    let service = StreamableHttpService::new(
        move || {
            Ok(NotaBeneMcpServer::new(
                bridge.clone(),
                reader.clone(),
                can_write,
            ))
        },
        Arc::new(session_manager),
        config,
    );
    let router = axum::Router::new().nest_service("/mcp", service).layer(
        axum::middleware::from_fn_with_state(Arc::new(token), require_bearer),
    );

    let shutdown = cancel.clone();
    let task_app = app.clone();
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
        emit_status(&task_app, false, None, message);
    });

    emit_status(&app, true, Some(port), None);
    Ok(ServerHandle {
        port,
        cancel,
        running,
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::{has_expected_bearer, read_bounded};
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
}
