//! The student's own agent, over the Agent Client Protocol (plan §2.1,
//! *Your own agent*). Experimental, and off unless chosen: nothing in here
//! runs until the student asks for it.
//!
//! A chat (`session.rs`) is a process of the engine, a private way into the
//! library (`access.rs`) that exists only for it, and a transcript. There is
//! one at a time, and it ends with the app.
mod access;
mod check;
mod context;
mod discover;
mod options;
mod permission;
mod preview;
mod process;
mod registry;
mod scope;
mod session;
mod transcript;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use notabene_core::note::undo::run::{Kept, RunJournal};
use tauri::{AppHandle, Emitter, Manager, State};

use access::ChatAccess;
use permission::Rules;
use session::{Chat, Ends, Opening};

pub use check::AcpCheck;
pub use context::About as AcpAbout;
pub use options::Pick as AcpPick;
pub use permission::Decision as AcpDecision;
pub use registry::{AcpEngine, AcpPresence};
pub use scope::Scope as AcpScope;
pub use session::View as AcpChat;
#[cfg(test)]
pub use {
    options::{Choice, Kind as OptionKind, Setting},
    permission::Card,
    preview::{Hunk, Named, Preview},
    session::{SignIn, State as ChatState},
    transcript::{Answer, Body, Line, Notice, Progress, Step},
};

#[derive(Default)]
pub struct Agents {
    groups: process::Groups,
    checking: tokio::sync::Mutex<()>,
    chat: Mutex<Option<Arc<Chat>>>,
}

impl Agents {
    fn chat(&self, id: &str) -> Result<Arc<Chat>, String> {
        let chat = self.chat.lock().unwrap_or_else(PoisonError::into_inner);
        let chat = chat.as_ref().filter(|chat| chat.id == id);
        chat.cloned().ok_or_else(|| "ACP_ENDED".into())
    }

    /// Put `next` in the place of the chat there was, which ends.
    fn replace(&self, next: Option<Arc<Chat>>) {
        let mut chat = self.chat.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(before) = std::mem::replace(&mut *chat, next) {
            before.close();
        }
    }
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

fn start(
    engine: &'static registry::Engine,
    what: &str,
    groups: &process::Groups,
) -> Result<
    (
        process::Process,
        tokio::process::ChildStdin,
        tokio::process::ChildStdout,
    ),
    &'static str,
> {
    let places = discover::places();
    let program = match discover::presence(engine, &places) {
        (_, Some(program)) => program,
        (AcpPresence::AdapterMissing, None) => return Err("ACP_ADAPTER_MISSING"),
        _ => return Err("ACP_MISSING"),
    };
    let folder = workspace()
        .ok_or("ACP_STORAGE")?
        .join(format!("{what}-{:032x}", rand::random::<u128>()));
    process::Process::start(engine, &program, &places, folder, groups)
}

/// Start one engine, ask whether it is ready, and end it. Errors are `ACP_*`
/// codes, translated where they are shown.
#[tauri::command]
pub async fn acp_check(agents: State<'_, Agents>, engine: String) -> Result<AcpCheck, String> {
    let _one_at_a_time = agents.checking.try_lock().map_err(|_| "ACP_BUSY")?;
    let engine = registry::engine(&engine).ok_or("ACP_MISSING")?;
    let (process, input, output) = start(engine, "check", &agents.groups)?;
    let result = check::check(engine, input, output, process.folder.clone()).await;
    drop(process);
    Ok(result?)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpChatRequest {
    engine: String,
    /// The model and effort of the student's last chat with it.
    picks: Vec<AcpPick>,
    /// The student's global setting for agents, which wins over a chat's.
    read_only: bool,
    language: String,
    today: String,
    /// What they always want of an agent.
    standing: String,
}

/// Start a chat, and end the one there was. Its news arrives as `acp-chat`
/// events, each an `AcpChat` with the lines that changed.
#[tauri::command]
pub async fn acp_chat_open(
    app: AppHandle,
    agents: State<'_, Agents>,
    request: AcpChatRequest,
) -> Result<AcpChat, String> {
    agents.replace(None);
    let engine = registry::engine(&request.engine).ok_or("ACP_MISSING")?;
    let (bridge, reader) = crate::mcp::tool_parts(&app);
    let rules = Rules {
        read_only: request.read_only || reader.store.is_read_only(),
        // Those tools need a run id of their own before a chat may use them.
        may_spend: false,
    };
    let (access, events) = ChatAccess::open(
        (bridge, reader),
        engine.name,
        // Nothing, until a message says what.
        AcpScope::Selection { note_ids: vec![] },
        rules,
        engine.patience,
    )
    .await
    .map_err(|_| "ACP_STORAGE")?;
    let (process, input, output) = start(engine, "chat", &agents.groups)?;
    let window = app.clone();
    let opening = Opening {
        engine,
        access,
        events,
        picks: request.picks,
        guide: context::guide(&request.language, &request.today, &request.standing),
        tell: Box::new(move |view| {
            let _ = window.emit_to("main", "acp-chat", view);
        }),
    };
    let ends = Ends {
        input: Box::new(input),
        output: Box::new(output),
        folder: process.folder.clone(),
        process: Some(process),
    };
    let chat = Chat::open(opening, ends);
    let view = chat.view();
    agents.replace(Some(chat));
    Ok(view)
}

/// The chat there is, for a window that was reloaded.
#[tauri::command]
pub fn acp_chat_view(agents: State<'_, Agents>) -> Option<AcpChat> {
    let chat = agents.chat.lock().unwrap_or_else(PoisonError::into_inner);
    chat.as_ref().map(|chat| chat.view())
}

#[tauri::command]
pub fn acp_chat_send(
    agents: State<'_, Agents>,
    chat: String,
    text: String,
    about: AcpAbout,
) -> Result<(), String> {
    Ok(agents.chat(&chat)?.send(text, about)?)
}

/// Answers with the messages that were waiting and were not sent.
#[tauri::command]
pub fn acp_chat_stop(agents: State<'_, Agents>, chat: String) -> Result<Vec<String>, String> {
    Ok(agents.chat(&chat)?.stop())
}

/// `false` when the card is no longer open.
#[tauri::command]
pub fn acp_chat_answer(
    agents: State<'_, Agents>,
    chat: String,
    card: String,
    decision: AcpDecision,
) -> Result<bool, String> {
    Ok(agents.chat(&chat)?.answer(&card, decision))
}

#[tauri::command]
pub fn acp_chat_sign_in(
    agents: State<'_, Agents>,
    chat: String,
    method: String,
) -> Result<(), String> {
    agents.chat(&chat)?.sign_in(method);
    Ok(())
}

#[tauri::command]
pub fn acp_chat_choose(
    agents: State<'_, Agents>,
    chat: String,
    pick: AcpPick,
) -> Result<(), String> {
    Ok(agents.chat(&chat)?.choose(pick)?)
}

/// What a turn changed, to be undone by `library_undo_run`.
#[tauri::command]
pub fn acp_chat_journal(
    agents: State<'_, Agents>,
    chat: String,
    run_id: String,
) -> Result<RunJournal, String> {
    Ok(agents.chat(&chat)?.journal(&run_id)?)
}

#[tauri::command]
pub fn acp_chat_undone(
    agents: State<'_, Agents>,
    chat: String,
    run_id: String,
    kept: Vec<Kept>,
) -> Result<(), String> {
    agents.chat(&chat)?.undone(&run_id, kept);
    Ok(())
}

#[tauri::command]
pub fn acp_chat_close(agents: State<'_, Agents>, chat: String) {
    if agents.chat(&chat).is_ok() {
        agents.replace(None);
    }
}
