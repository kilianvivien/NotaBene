//! Request/response bridge between the embedded MCP server and the webview.
//!
//! Forwarded calls await a webview answer. Native reads only send a completion
//! notification for the activity log and never enter the pending map.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

/// MCP client identity from the protocol `initialize` handshake, forwarded so
/// the activity indicator and log can name the connected agent.
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[derive(Clone, serde::Serialize)]
pub struct ClientInfo {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The turn of a chat the call belongs to, which its versions carry and
    /// its undo goes by. Outside clients have none.
    #[serde(rename = "runId", skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[derive(serde::Serialize, Clone)]
pub(crate) struct BridgeRequestPayload {
    id: String,
    method: &'static str,
    args: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    client: Option<ClientInfo>,
    #[serde(rename = "nativeOutcome", skip_serializing_if = "Option::is_none")]
    native_outcome: Option<NativeOutcome>,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[derive(Clone, serde::Serialize)]
pub(crate) struct NativeOutcome {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Webview answer to one bridge request.
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[derive(serde::Deserialize)]
pub struct BridgeResponse {
    pub ok: bool,
    #[serde(default)]
    pub result: Option<Value>,
    #[serde(default)]
    pub error: Option<Value>,
}

pub enum BridgeCallError {
    /// The event could not reach the webview.
    Emit(String),
    /// The webview did not answer in time (window closed, dialog unanswered).
    Timeout,
    /// Structured error payload produced by the frontend executor.
    Tool(Value),
}

/// The note the editor holds, if any (`docs/m3-coediting.md` §3, piece 1).
/// A native write to a note's text checks it and commits under one lock,
/// which `mcp_editor_lease` also takes before the editor reads a note to open.
pub type Lease = std::sync::Arc<std::sync::Mutex<Option<String>>>;

/// How long a read waits for the editor to save what the student typed.
/// Past it the read answers from the store: older by an autosave, but still a
/// revision the editor knows.
const FLUSH_TIMEOUT: Duration = Duration::from_secs(3);

pub struct McpBridge {
    /// `None` only in tests, which have no window to forward to.
    pub(super) app: Option<AppHandle>,
    pending: Mutex<HashMap<String, oneshot::Sender<BridgeResponse>>>,
    counter: AtomicU64,
    lease: Lease,
    pub untitled: Mutex<String>,
}

impl McpBridge {
    pub fn new(app: AppHandle) -> Self {
        Self::over(Some(app))
    }

    #[cfg(test)]
    pub fn detached() -> Self {
        Self::over(None)
    }

    fn over(app: Option<AppHandle>) -> Self {
        Self {
            app,
            pending: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(0),
            lease: Lease::default(),
            untitled: Mutex::new("Untitled note".into()),
        }
    }

    pub fn lease(&self) -> Lease {
        self.lease.clone()
    }

    /// Record which note the editor holds. Waits for a native write that is
    /// committing under the lease, so the editor then reads that commit.
    pub fn set_lease(&self, note_id: Option<String>) {
        *self
            .lease
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = note_id;
    }

    pub fn holds(&self, note_id: &str) -> bool {
        self.lease
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_deref()
            == Some(note_id)
    }

    /// Ask the editor to save the held note before it is read. Best effort:
    /// a window that does not answer leaves the last autosave to be read.
    pub async fn flush_editor(&self, note_id: &str) {
        if self.holds(note_id) {
            let args = serde_json::json!({ "noteId": note_id });
            let _ = self.call("flush_editor", args, None, FLUSH_TIMEOUT).await;
        }
    }

    pub fn report_read(
        &self,
        method: &'static str,
        client: Option<ClientInfo>,
        note_id: Option<String>,
        result: &Result<Value, Value>,
    ) {
        // The activity log needs a navigation target, never the document.
        let target = note_id.map_or(Value::Null, |id| {
            serde_json::json!({
                "noteId": id,
                "title": result.as_ref().ok().and_then(|row| row.get("title")),
            })
        });
        self.report_native(method, client, target, result);
    }

    /// Log a call the server answered itself. `target` is what
    /// `requestTarget` reads (a note id and a title), never a document.
    pub fn report_native(
        &self,
        method: &'static str,
        client: Option<ClientInfo>,
        target: Value,
        result: &Result<Value, Value>,
    ) {
        let error = result
            .as_ref()
            .err()
            .and_then(|payload| payload["message"].as_str())
            .map(String::from);
        let payload = BridgeRequestPayload {
            id: format!("mcp_{}", self.counter.fetch_add(1, Ordering::Relaxed)),
            method,
            args: target,
            client,
            native_outcome: Some(NativeOutcome {
                ok: result.is_ok(),
                error,
            }),
        };
        let _ = self.emit(payload);
    }

    /// Whether the student can see the main window. Closing it with the
    /// menu-bar icon shown only hides it: the webview still holds the note it
    /// had open, but nobody is looking at it. A minimised window counts as
    /// open.
    pub fn window_visible(&self) -> bool {
        self.app
            .as_ref()
            .and_then(|app| app.get_webview_window("main"))
            .and_then(|window| window.is_visible().ok())
            .unwrap_or(false)
    }

    /// The version `get_app_state` reports, as the webview's `__APP_VERSION__`
    /// does (both come from the same release bump).
    pub fn app_version(&self) -> String {
        self.app.as_ref().map_or_else(
            || env!("CARGO_PKG_VERSION").into(),
            |app| app.package_info().version.to_string(),
        )
    }

    fn emit(&self, payload: BridgeRequestPayload) -> Result<(), String> {
        let app = self.app.as_ref().ok_or("no window")?;
        app.emit_to("main", "notabene-mcp-request", payload)
            .map_err(|error| error.to_string())
    }

    /// Forward one MCP call to the webview and await its answer.
    pub async fn call(
        &self,
        method: &'static str,
        args: Value,
        client: Option<ClientInfo>,
        timeout: Duration,
    ) -> Result<Value, BridgeCallError> {
        let id = format!("mcp_{}", self.counter.fetch_add(1, Ordering::Relaxed));
        let (sender, receiver) = oneshot::channel();
        self.pending
            .lock()
            .expect("mcp bridge lock poisoned")
            .insert(id.clone(), sender);

        let payload = BridgeRequestPayload {
            id: id.clone(),
            method,
            args,
            client,
            native_outcome: None,
        };
        if let Err(err) = self.emit(payload) {
            self.forget(&id);
            return Err(BridgeCallError::Emit(err));
        }

        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(response)) if response.ok => Ok(response.result.unwrap_or(Value::Null)),
            Ok(Ok(response)) => Err(BridgeCallError::Tool(
                response
                    .error
                    .unwrap_or_else(|| Value::String("unknown error".into())),
            )),
            // Sender dropped without answering; should not happen.
            Ok(Err(_)) => {
                self.forget(&id);
                Err(BridgeCallError::Timeout)
            }
            Err(_) => {
                self.forget(&id);
                Err(BridgeCallError::Timeout)
            }
        }
    }

    /// Resolve a pending request from the `mcp_bridge_respond` command.
    pub fn resolve(&self, id: &str, response: BridgeResponse) {
        let sender = self
            .pending
            .lock()
            .expect("mcp bridge lock poisoned")
            .remove(id);
        if let Some(sender) = sender {
            let _ = sender.send(response);
        }
    }

    fn forget(&self, id: &str) {
        self.pending
            .lock()
            .expect("mcp bridge lock poisoned")
            .remove(id);
    }
}
