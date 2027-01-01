//! The engines NotaBene knows how to start, as data. An engine that is not in
//! this table cannot be started: there is no free-text command (plan §2.1).
use std::time::Duration;

use serde::Serialize;

use super::permission::Patience;

pub struct Engine {
    pub id: &'static str,
    pub name: &'static str,
    pub maker: &'static str,
    /// The program that speaks ACP.
    pub program: &'static str,
    /// The engine itself, when `program` is only an adapter for it, and the
    /// variable that tells the adapter where it is.
    pub behind: Option<(&'static str, &'static str)>,
    pub install: &'static str,
    pub docs: &'static str,
    /// The session mode in which the engine asks before it uses its own tools.
    /// Both engines start in a more permissive one.
    pub ask_mode: &'static str,
    /// Whether, even in `ask_mode`, the engine reads files anywhere on the Mac
    /// without asking. Measured, not documented: see the plan's phase 0 table.
    pub reads_without_asking: bool,
    /// Whether conversations with it have been tried. Until then it can be found
    /// and tested, and not chosen.
    pub chats: bool,
    /// How long it waits for one of our tools, less a margin to answer in.
    /// Measured too.
    pub patience: Patience,
}

pub const ENGINES: [Engine; 2] = [
    Engine {
        id: "vibe",
        name: "Mistral Vibe",
        maker: "Mistral AI",
        program: "vibe-acp",
        behind: None,
        install: "uv tool install mistral-vibe",
        docs: "https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides",
        ask_mode: "ask",
        reads_without_asking: false,
        chats: true,
        // Sixty seconds for a whole program, whose calls share a connection.
        patience: Patience::Connection(Duration::from_secs(45)),
    },
    Engine {
        id: "codex",
        name: "Codex",
        maker: "OpenAI",
        program: "codex-acp",
        behind: Some(("codex", "CODEX_PATH")),
        install: "npm install -g @openai/codex @agentclientprotocol/codex-acp",
        docs: "https://developers.openai.com/codex/",
        ask_mode: "read-only",
        reads_without_asking: true,
        chats: false,
        patience: Patience::Call(Duration::from_secs(45)),
    },
];

pub fn engine(id: &str) -> Option<&'static Engine> {
    ENGINES.iter().find(|engine| engine.id == id)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AcpPresence {
    Missing,
    /// The engine is there, but not the adapter that speaks ACP for it.
    AdapterMissing,
    Installed,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpEngine {
    pub id: &'static str,
    pub name: &'static str,
    pub maker: &'static str,
    pub presence: AcpPresence,
    pub program: Option<String>,
    pub install: &'static str,
    pub docs: &'static str,
    pub reads_without_asking: bool,
    pub chats: bool,
}
