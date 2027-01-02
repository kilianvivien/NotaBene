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
mod history;
mod options;
mod permission;
mod preview;
mod process;
mod registry;
mod scope;
mod session;
mod transcript;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use notabene_core::note::undo::run::{Kept, Restored, RunJournal};
use tauri::{AppHandle, Emitter, Manager, State};

use access::ChatAccess;
use history::{Saved, Shelf};
use permission::Rules;
use session::{Chat, Ends, Opening};

pub use check::AcpCheck;
pub use context::About as AcpAbout;
pub use history::{AcpChatStorage, AcpSavedChat};
pub use options::Pick as AcpPick;
pub use permission::Decision as AcpDecision;
pub use process::Groups;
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
    /// Chats are opened, ended and deleted one after the other.
    turning: tokio::sync::Mutex<()>,
    chat: Mutex<Option<Arc<Chat>>>,
}

impl Agents {
    fn chat(&self, id: &str) -> Result<Arc<Chat>, String> {
        let chat = self.chat.lock().unwrap_or_else(PoisonError::into_inner);
        let chat = chat.as_ref().filter(|chat| chat.id == id);
        chat.cloned().ok_or_else(|| "ACP_ENDED".into())
    }

    fn live(&self) -> Option<Arc<Chat>> {
        let chat = self.chat.lock().unwrap_or_else(PoisonError::into_inner);
        chat.clone()
    }

    /// End the chat there is. What was said stays on this Mac.
    async fn end(&self) {
        let chat = {
            let mut chat = self.chat.lock().unwrap_or_else(PoisonError::into_inner);
            chat.take()
        };
        if let Some(chat) = chat {
            chat.leave().await;
        }
    }
}

/// The engines that run, for the server that Claude reaches: a chat has its
/// own way into the library, and no other.
pub fn groups(app: &AppHandle) -> process::Groups {
    app.state::<Agents>().groups.clone()
}

pub fn init(app: &AppHandle) {
    app.manage(Agents::default());
}

pub fn shutdown(app: &AppHandle) {
    if let Some(chat) = app.state::<Agents>().live() {
        chat.save();
    }
    app.state::<Agents>().groups.end_all();
}

/// Outside app data and the library folder, which a coding agent should not
/// find itself in.
fn workspace() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("NotaBene Agent Chats"))
}

fn shelf(app: &AppHandle) -> Result<Shelf, String> {
    let app_data = crate::db::data_dir(app).map_err(|_| "ACP_STORAGE")?;
    let library = app.state::<crate::db::location::LibraryAccess>();
    let workspace = workspace().ok_or("ACP_STORAGE")?;
    Ok(Shelf::new(&app_data, library.directory(), workspace))
}

/// File work off the async threads.
async fn on_shelf<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce(Shelf) -> Result<T, &'static str> + Send + 'static,
) -> Result<T, String> {
    let shelf = shelf(app)?;
    let done = tauri::async_runtime::spawn_blocking(move || work(shelf)).await;
    Ok(done.map_err(|error| error.to_string())??)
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
    folder: &Path,
    keep: bool,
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
    process::Process::start(engine, &program, &places, folder.into(), keep, groups)
}

/// Start one engine, ask whether it is ready, and end it. Errors are `ACP_*`
/// codes, translated where they are shown.
#[tauri::command]
pub async fn acp_check(agents: State<'_, Agents>, engine: String) -> Result<AcpCheck, String> {
    let _one_at_a_time = agents.checking.try_lock().map_err(|_| "ACP_BUSY")?;
    let engine = registry::engine(&engine).ok_or("ACP_MISSING")?;
    let folder = workspace()
        .ok_or("ACP_STORAGE")?
        .join(format!("check-{:032x}", rand::random::<u128>()));
    let (process, input, output) = start(engine, &folder, false, &agents.groups)?;
    let result = check::check(engine, input, output, process.folder.clone()).await;
    drop(process);
    Ok(result?)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpChatRequest {
    engine: String,
    /// One kept on this Mac, to go on with.
    chat: Option<String>,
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
    let _in_turn = agents.turning.lock().await;
    agents.end().await;
    let engine = registry::engine(&request.engine).ok_or("ACP_MISSING")?;
    let saved = match request.chat {
        Some(id) => on_shelf(&app, move |shelf| shelf.read(&id)).await?,
        None => Saved::new(&history::new_id(), engine.id, ""),
    };
    if saved.engine != engine.id {
        return Err("ACP_UNREADABLE".into());
    }
    let place = shelf(&app)?.place(&saved.id)?;
    let (bridge, reader) = crate::mcp::tool_parts(&app);
    let rules = Rules {
        read_only: request.read_only || reader.store.is_read_only(),
        // Those tools need a run id of their own before a chat may use them.
        may_spend: false,
    };
    let (mut access, events) = ChatAccess::open(
        (bridge, reader),
        engine.name,
        // Nothing, until a message says what.
        AcpScope::Selection { note_ids: vec![] },
        rules,
        engine.patience,
    )
    .await
    .map_err(|_| "ACP_STORAGE")?;
    if !saved.alias.is_empty() {
        access.alias.clone_from(&saved.alias);
    }
    let (process, input, output) = start(engine, &place.folder, true, &agents.groups)?;
    let window = app.clone();
    let opening = Opening {
        engine,
        access,
        events,
        picks: request.picks,
        guide: context::guide(&request.language, &request.today, &request.standing),
        place: Some(place),
        saved,
        back: context::back(&request.today),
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
    *agents.chat.lock().unwrap_or_else(PoisonError::into_inner) = Some(chat);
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

/// The student's setting for what agents may do, also in the chat that is open.
/// One that was opened for reading only stays that way until it is opened
/// again: its engine was not told of the other tools.
#[tauri::command]
pub fn acp_read_only(agents: State<'_, Agents>, read_only: bool) {
    if let Some(chat) = agents.live() {
        chat.read_only(read_only);
    }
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

/// What a turn changed, to be undone by `library_undo_run`. Also of a chat
/// whose engine does not run.
#[tauri::command]
pub async fn acp_chat_journal(
    app: AppHandle,
    agents: State<'_, Agents>,
    chat: String,
    run_id: String,
) -> Result<RunJournal, String> {
    if let Ok(chat) = agents.chat(&chat) {
        return Ok(chat.journal(&run_id)?);
    }
    on_shelf(&app, move |shelf| {
        let mut saved = shelf.read(&chat)?;
        Ok(saved.journals.remove(&run_id).unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn acp_chat_undone(
    app: AppHandle,
    agents: State<'_, Agents>,
    chat: String,
    run_id: String,
    restored: Restored,
    kept: Vec<Kept>,
) -> Result<(), String> {
    let _in_turn = agents.turning.lock().await;
    if let Ok(chat) = agents.chat(&chat) {
        let undone = move || chat.undone(&run_id, restored, kept);
        let done = tauri::async_runtime::spawn_blocking(undone).await;
        return done.map_err(|error| error.to_string());
    }
    let view = on_shelf(&app, move |shelf| {
        let mut saved = shelf.read(&chat)?;
        saved.undone(&run_id, restored, kept);
        shelf.place(&chat)?.write(&saved)?;
        saved.view()
    })
    .await?;
    let _ = app.emit_to("main", "acp-chat", view);
    Ok(())
}

/// End it. It stays on this Mac, and can be gone on with.
#[tauri::command]
pub async fn acp_chat_close(agents: State<'_, Agents>, chat: String) -> Result<(), String> {
    let _in_turn = agents.turning.lock().await;
    if agents.chat(&chat).is_ok() {
        agents.end().await;
    }
    Ok(())
}

/// The chats of this library that are kept on this Mac, newest first.
#[tauri::command]
pub async fn acp_chats(app: AppHandle) -> Result<Vec<AcpSavedChat>, String> {
    on_shelf(&app, |shelf| Ok(shelf.list())).await
}

/// One of them, to be read. Starts nothing.
#[tauri::command]
pub async fn acp_chat_read(
    app: AppHandle,
    agents: State<'_, Agents>,
    chat: String,
) -> Result<AcpChat, String> {
    if let Ok(chat) = agents.chat(&chat) {
        return Ok(chat.view());
    }
    on_shelf(&app, move |shelf| shelf.read(&chat)?.view()).await
}

/// Delete a chat and the folder its engine worked in. For good.
#[tauri::command]
pub async fn acp_chat_delete(
    app: AppHandle,
    agents: State<'_, Agents>,
    chat: String,
) -> Result<(), String> {
    let _in_turn = agents.turning.lock().await;
    if agents.chat(&chat).is_ok() {
        agents.end().await;
    }
    on_shelf(&app, move |shelf| shelf.place(&chat)?.delete()).await
}

/// What all chats take up, those of other libraries included.
#[tauri::command]
pub async fn acp_chats_storage(app: AppHandle) -> Result<AcpChatStorage, String> {
    on_shelf(&app, |shelf| Ok(shelf.storage())).await
}

/// Delete them all, the one that is open too.
#[tauri::command]
pub async fn acp_chats_clear(app: AppHandle, agents: State<'_, Agents>) -> Result<(), String> {
    let _in_turn = agents.turning.lock().await;
    agents.end().await;
    on_shelf(&app, |shelf| shelf.clear()).await
}
