//! The student's own agent, over the Agent Client Protocol (plan §2.1,
//! *Your own agent*). Experimental, and off unless chosen: nothing in here
//! runs until the student asks for it.
//!
//! Built so far: finding the engines, starting and ending their process,
//! asking one whether it is ready, and the private way into the library that
//! a chat will use. There is no conversation yet, so nothing opens that way in.
#[cfg_attr(not(test), expect(dead_code, reason = "phase 4 opens chats"))]
mod access;
mod check;
mod discover;
#[cfg_attr(not(test), expect(dead_code, reason = "phase 4 opens chats"))]
mod permission;
#[cfg_attr(not(test), expect(dead_code, reason = "phase 4 opens chats"))]
mod preview;
mod process;
mod registry;
#[cfg_attr(not(test), expect(dead_code, reason = "phase 4 opens chats"))]
mod scope;

use std::path::PathBuf;

use tauri::{AppHandle, Manager, State};

pub use check::AcpCheck;
pub use registry::{AcpEngine, AcpPresence};

#[derive(Default)]
pub struct Agents {
    groups: process::Groups,
    checking: tokio::sync::Mutex<()>,
}

pub fn init(app: &AppHandle) {
    app.manage(Agents::default());
}

pub fn shutdown(app: &AppHandle) {
    app.state::<Agents>().groups.end_all();
}

/// Outside app data and the library folder, which a coding agent should not
/// find itself in.
fn workspace() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("NotaBene Agent Chats"))
}

/// Which engines are installed. Looks at files only and starts nothing.
#[tauri::command]
pub async fn acp_engines() -> Result<Vec<AcpEngine>, String> {
    tauri::async_runtime::spawn_blocking(discover::list)
        .await
        .map_err(|error| error.to_string())
}

/// Start one engine, ask whether it is ready, and end it. Errors are `ACP_*`
/// codes, translated where they are shown.
#[tauri::command]
pub async fn acp_check(agents: State<'_, Agents>, engine: String) -> Result<AcpCheck, String> {
    let _one_at_a_time = agents.checking.try_lock().map_err(|_| "ACP_BUSY")?;
    let engine = registry::engine(&engine).ok_or("ACP_MISSING")?;
    let places = discover::places();
    let program = match discover::presence(engine, &places) {
        (_, Some(program)) => program,
        (AcpPresence::AdapterMissing, None) => return Err("ACP_ADAPTER_MISSING".into()),
        _ => return Err("ACP_MISSING".into()),
    };
    let folder = workspace()
        .ok_or("ACP_STORAGE")?
        .join(format!("check-{:032x}", rand::random::<u128>()));
    let (process, input, output) =
        process::Process::start(engine, &program, &places, folder, &agents.groups)?;
    let result = check::check(engine, input, output, process.folder.clone()).await;
    drop(process);
    Ok(result?)
}
