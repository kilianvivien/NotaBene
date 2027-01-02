//! A chat's own way into the library: an MCP server on a port and a token
//! that exist only for that chat, whether or not outside clients may connect.
//! It is the same server they reach, behind `Desk`, so there is one place
//! where a chat's calls are checked and no second set of tools.
use std::collections::HashMap;
use std::sync::Arc;

use notabene_core::note::undo::run::RunJournal;
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ListToolsResult,
    PaginatedRequestParams, ServerConfig, Tool,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::permission::{Decision, Desk, Event, Outcome, Patience, Rules};
use super::scope::{Guard, Scope};
use crate::mcp::bridge::{BridgeCallError, McpBridge};
use crate::mcp::native::Reader;
use crate::mcp::server::{start_private, ServerHandle};
use crate::mcp::tools::{to_tool_result, NotaBeneMcpServer};

const PREFIX: &str = "notabene_";

/// Outside clients are told to call it first. In a chat each message says what
/// is open, and an agent that asked anyway once refused to work because the
/// window was closed.
const APP_STATE: &str = "notabene_get_app_state";
const APP_STATE_IN_A_CHAT: &str = "What else is on the student's screen: the task selected in the Tasks view, the notes they picked in the list, the active view. Only for a request about one of those. The open note and the passage selected in it come with each message, and need no call.";

pub struct ChatAccess {
    /// What to call the server in the engine's session. Random, so that
    /// nothing in a note can name it, and a request that does is ours.
    pub alias: String,
    pub url: String,
    /// In memory only.
    pub token: String,
    desk: Arc<Desk>,
    server: ServerHandle,
}

fn random() -> String {
    format!("{:032x}", rand::random::<u128>())
}

impl ChatAccess {
    pub async fn open(
        (bridge, reader): (Arc<McpBridge>, Reader),
        engine: &'static str,
        scope: Scope,
        rules: Rules,
        patience: Patience,
    ) -> Result<(Self, mpsc::UnboundedReceiver<Event>), String> {
        let guard = Guard::new(reader.store.clone(), scope);
        let (desk, events) = Desk::new(guard, bridge.clone(), rules, patience);
        let token = random() + &random();
        let at_desk = desk.clone();
        let server = start_private(token.clone(), move || ChatServer {
            inner: NotaBeneMcpServer::new(bridge.clone(), reader.clone(), !rules.read_only),
            engine,
            desk: at_desk.clone(),
            connected: Instant::now(),
        })
        .await?;
        let access = Self {
            alias: format!("nb{}", &random()[..12]),
            url: format!("http://127.0.0.1:{}/mcp", server.port),
            token,
            desk,
            server,
        };
        Ok((access, events))
    }

    pub fn answer(&self, card: &str, decision: Decision) -> bool {
        self.desk.answer(card, decision)
    }

    /// What the agent does from now on belongs to the turn `run_id`.
    pub fn begin_turn(&self, run_id: &str) {
        self.desk.begin_turn(run_id);
    }

    /// What the agent may reach from now on.
    pub fn set_scope(&self, scope: Scope) {
        self.desk.set_scope(scope);
    }

    pub fn read_only(&self, read_only: bool) {
        self.desk.read_only(read_only);
    }

    pub async fn described(&self) -> String {
        self.desk.described().await
    }

    pub fn end_turn(&self) {
        self.desk.end_turn();
    }

    /// What a turn changed, or `None` while one of its changes may still come.
    pub fn journal(&self, run_id: &str) -> Option<RunJournal> {
        self.desk.journal(run_id)
    }

    pub fn journals(&self) -> HashMap<String, RunJournal> {
        self.desk.journals()
    }

    pub fn restore(&self, journals: HashMap<String, RunJournal>, from: u64) {
        self.desk.restore(journals, from);
    }

    /// A turn that was undone has nothing left to undo.
    pub fn forget(&self, run_id: &str) {
        self.desk.forget(run_id);
    }

    pub fn stop(&self) {
        self.desk.withdraw();
    }

    /// The token and the port die here. The journals stay, for undo.
    pub fn close(&self) {
        self.desk.close();
        self.server.shutdown();
    }

    /// Whether every change that was asked for has ended.
    pub fn idle(&self) -> bool {
        self.desk.idle()
    }

    /// The open note as it is saved, if this chat may know of it. What the
    /// student typed last is saved first.
    pub async fn open_note(&self, id: &str) -> Option<(String, String)> {
        self.desk.open_note(id).await
    }
}

impl Drop for ChatAccess {
    fn drop(&mut self) {
        self.close();
    }
}

/// One MCP session of the chat's engine.
struct ChatServer {
    inner: NotaBeneMcpServer,
    engine: &'static str,
    desk: Arc<Desk>,
    connected: Instant,
}

/// Read back what the server answered: a value, or `{"error": …}`.
fn outcome(result: &CallToolResult) -> Outcome {
    let text = result.content.iter().find_map(|block| block.as_text());
    let value: Value = text
        .and_then(|text| serde_json::from_str(&text.text).ok())
        .unwrap_or_default();
    if result.is_error == Some(true) {
        Err(value.get("error").cloned().unwrap_or(value))
    } else {
        Ok(value)
    }
}

impl ServerHandler for ChatServer {
    fn get_info(&self) -> ServerConfig {
        let mut info = self.inner.get_info();
        let note = " In this chat, NotaBene says with each message which note is open and what is \
             selected in it, so there is no need to call notabene_get_app_state first. \
             The student sees each change and decides on it, and you may reach \
             only the notes they chose. If a tool answers that they have not answered yet, end \
             your turn: NotaBene tells you what they decide.";
        info.instructions = Some(info.instructions.unwrap_or_default() + note);
        info
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        self.inner.get_tool(name)
    }

    async fn list_tools(
        &self,
        request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let mut listed = self.inner.list_tools(request, context).await?;
        listed.tools.retain(|tool| {
            let name = tool.name.strip_prefix(PREFIX);
            name.is_some_and(|name| self.desk.offers(name))
        });
        for tool in &mut listed.tools {
            if tool.name == APP_STATE {
                tool.description = Some(APP_STATE_IN_A_CHAT.into());
            }
        }
        Ok(listed)
    }

    async fn call_tool(
        &self,
        mut request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let args = request.arguments.take().unwrap_or_default();
        let name = request.name.to_string();
        let tool = name.strip_prefix(PREFIX).unwrap_or_default();
        let (inner, engine) = (self.inner.clone(), self.engine);
        let run = move |args, run_id| async move {
            let inner = inner.in_turn(engine, run_id);
            request.arguments = Some(args);
            match inner.call_tool(request, context).await {
                Ok(CallToolResponse::Complete(result)) => outcome(&result),
                Ok(_) => Err(json!({"code":"internal_error","message":"Unexpected answer"})),
                Err(error) => Err(json!({
                    "code": "invalid_input", "message": error.message, "recoverable": true,
                })),
            }
        };
        let done = self.desk.serve(tool, args, self.connected, run).await;
        to_tool_result(done.map_err(BridgeCallError::Tool)).map(Into::into)
    }
}

#[cfg(test)]
pub(super) mod live;
#[cfg(test)]
pub(super) mod tests;
