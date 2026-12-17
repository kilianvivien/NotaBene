//! Agent access: an embedded MCP server on loopback, plus the Tauri commands
//! the webview uses to control it and to answer forwarded requests.

pub mod bridge;
mod native;
pub mod server;
pub mod setup;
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
    app.manage(McpShared {
        bridge: Arc::new(McpBridge::new(app.clone())),
        server: Mutex::new(None),
    });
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
pub fn mcp_write_client_config(client: String, port: u16, token: String) -> Result<String, String> {
    setup::write_client_config(&client, port, &token)
}
