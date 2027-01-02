//! Agent access: an embedded MCP server on loopback, plus the Tauri commands
//! the webview uses to control it and to answer forwarded requests.

pub mod bridge;
pub(crate) mod native;
pub mod server;
pub mod setup;
pub mod stdio;
pub mod tools;

use std::sync::Arc;

use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex;

use bridge::{BridgeResponse, McpBridge};
use server::ServerHandle;

pub struct McpShared {
    bridge: Arc<McpBridge>,
    server: Mutex<Option<ServerHandle>>,
}

/// Register the shared MCP state; called once from the Tauri setup hook.
pub fn init(app: &AppHandle) {
    app.manage(native::Reader {
        store: app.state::<crate::db::Store>().inner().clone(),
        documents: Some(native::Documents::new(
            app.state::<crate::db::location::LibraryAccess>()
                .assets_path(),
            app.state::<crate::document_import::DocumentJobs>()
                .inner()
                .clone(),
        )),
        similarity: true,
    });
    app.manage(McpShared {
        bridge: Arc::new(McpBridge::new(app.clone())),
        server: Mutex::new(None),
    });
}

/// What a chat with the student's own agent serves its tools from
/// (`agents/access.rs`): the same store, bridge and editor lease as a pairing.
pub(crate) fn tool_parts(app: &AppHandle) -> (Arc<McpBridge>, native::Reader) {
    (
        app.state::<McpShared>().bridge.clone(),
        app.state::<native::Reader>().inner().clone(),
    )
}

/// Start (or restart with fresh settings) the embedded server. Returns the
/// port actually bound, which may differ from the preferred one.
#[tauri::command]
pub async fn mcp_start_server(
    app: AppHandle,
    state: State<'_, McpShared>,
    token: String,
    preferred_port: u16,
    scope: String,
) -> Result<u16, String> {
    // A short token would make the loopback port a free-for-all for anything
    // else running on the machine.
    if token.trim().len() < 16 {
        return Err("refusing to start with a weak pairing token".into());
    }
    if !(1024..=65525).contains(&preferred_port) {
        return Err("preferred port must be between 1024 and 65525".into());
    }
    if scope != "read" && scope != "write" {
        return Err("scope must be read or write".into());
    }

    let mut guard = state.server.lock().await;
    if let Some(existing) = guard.take() {
        existing.shutdown();
    }
    let handle = server::start_server(
        app,
        state.bridge.clone(),
        token,
        preferred_port,
        scope == "write",
    )
    .await?;
    let port = handle.port;
    *guard = Some(handle);
    Ok(port)
}

#[tauri::command]
pub async fn mcp_stop_server(state: State<'_, McpShared>) -> Result<(), String> {
    let mut guard = state.server.lock().await;
    if let Some(existing) = guard.take() {
        existing.shutdown();
    }
    Ok(())
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    running: bool,
    port: Option<u16>,
    error: Option<String>,
}

#[tauri::command]
pub async fn mcp_server_status(state: State<'_, McpShared>) -> Result<McpServerStatus, String> {
    let guard = state.server.lock().await;
    let (running, error) = guard
        .as_ref()
        .map(ServerHandle::status)
        .unwrap_or((false, None));
    Ok(McpServerStatus {
        running,
        port: running.then(|| guard.as_ref().expect("running server has handle").port),
        error,
    })
}

/// Webview answer to a forwarded `notabene-mcp-request` event.
#[tauri::command]
pub fn mcp_bridge_respond(
    state: State<'_, McpShared>,
    id: String,
    response: BridgeResponse,
) -> Result<(), String> {
    state.bridge.resolve(&id, response);
    Ok(())
}

/// Keep localized headings available even when no editor is responding.
#[tauri::command]
pub fn mcp_set_untitled(state: State<'_, McpShared>, untitled: String) {
    *state
        .bridge
        .untitled
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = untitled;
}

/// Which note the editor holds (`docs/m3-coediting.md` §3, piece 1), sent
/// before it reads a note to open and when it closes one. Off the main thread:
/// it waits for a native write committing under the lease.
#[tauri::command]
pub async fn mcp_editor_lease(
    state: State<'_, McpShared>,
    note_id: Option<String>,
) -> Result<(), String> {
    let bridge = state.bridge.clone();
    tauri::async_runtime::spawn_blocking(move || bridge.set_lease(note_id))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn mcp_connect_claude(
    port: u16,
    token: String,
    refresh: bool,
) -> Result<setup::ClaudeApps, String> {
    let home = dirs::home_dir().ok_or("CLAUDE_NOT_FOUND")?;
    let program = std::env::current_exe().map_err(|error| error.to_string())?;
    Ok(setup::connect(&home, &program, port, &token, refresh)?)
}

#[tauri::command]
pub fn mcp_disconnect_claude() -> Result<(), String> {
    let home = dirs::home_dir().ok_or("CLAUDE_NOT_FOUND")?;
    Ok(setup::disconnect(&home)?)
}

/// Internal agent reads use the server's store and helper cache, even when
/// external pairing is disabled. Scope and result filtering surround this
/// call in agentCommands. Never accept a mutation through this endpoint.
#[tauri::command]
pub async fn agent_read(
    app: AppHandle,
    method: String,
    args: serde_json::Value,
) -> serde_json::Value {
    use serde_json::json;
    let read = match native::Read::decode(&method, args) {
        Ok(read) => read,
        Err(error) => return json!({"ok":false,"code":"invalid_input","message":error}),
    };
    let reader = app.state::<native::Reader>().inner().clone();
    match tokio::time::timeout(read.timeout(), read.run(reader)).await {
        Ok(Ok(value)) => json!({"ok":true,"value":value}),
        Ok(Err(mut error)) => {
            error["ok"] = json!(false);
            error
        }
        Err(_) => {
            json!({"ok":false,"code":"storage_failed","message":"The library read timed out."})
        }
    }
}

/// Only turn metadata crosses IPC. No provider credentials or library writes.
#[tauri::command]
pub fn agent_step(input: String) -> Result<String, String> {
    notabene_core::agent::step(&input)
}

/// Return null only when no write was attempted because the editor holds
/// a source. The caller must never retry an IPC failure as a second write.
#[tauri::command]
pub async fn agent_write(
    app: AppHandle,
    method: String,
    args: serde_json::Value,
    run_id: String,
) -> serde_json::Value {
    use serde_json::{json, Value};
    let bridge = app.state::<McpShared>().bridge.clone();
    let untitled = bridge
        .untitled
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let write = match native::Write::decode(&method, args, untitled) {
        Ok(write) => write,
        Err(error) => return json!({"ok":false,"code":"invalid_input","message":error}),
    };
    let store = app.state::<crate::db::Store>().inner().clone();
    match write.commit(store, bridge.lease(), Some(run_id)).await {
        Some(Ok(value)) => json!({"ok":true,"value":value}),
        Some(Err(mut error)) => {
            error["ok"] = json!(false);
            error
        }
        None => Value::Null,
    }
}
