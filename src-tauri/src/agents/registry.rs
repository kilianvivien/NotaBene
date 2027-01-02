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
    pub args: &'static [&'static str],
    /// The engine itself, when `program` is only an adapter for it, and the
    /// variable that tells the adapter where it is.
    pub behind: Option<(&'static str, &'static str)>,
    pub install: &'static str,
    pub docs: &'static str,
    /// The session mode in which the engine asks before it uses its own tools.
    /// They all start in a more permissive one.
    pub ask_mode: &'static str,
    /// Whether, even in `ask_mode`, the engine reads files anywhere on the Mac
    /// without asking. Measured where `tried`: see the plan's phase 0 table.
    pub reads_without_asking: bool,
    /// Whether a conversation with it has been held, with the program itself. One
    /// that has not is built from its documentation, and Settings says so.
    pub tried: bool,
    /// How long it waits for one of our tools, less a margin to answer in.
    /// Measured too.
    pub patience: Patience,
}

pub const ENGINES: [Engine; 3] = [
    Engine {
        id: "vibe",
        name: "Mistral Vibe",
        maker: "Mistral AI",
        program: "vibe-acp",
        args: &[],
        behind: None,
        install: "uv tool install mistral-vibe",
        docs: "https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides",
        ask_mode: "ask",
        reads_without_asking: false,
        tried: true,
        // Sixty seconds for a whole program, whose calls share a connection.
        patience: Patience::Connection(Duration::from_secs(45)),
    },
    Engine {
        id: "codex",
        name: "Codex",
        maker: "OpenAI",
        program: "codex-acp",
        args: &[],
        behind: Some(("codex", "CODEX_PATH")),
        install: "npm install -g @openai/codex @agentclientprotocol/codex-acp",
        docs: "https://developers.openai.com/codex/",
        ask_mode: "read-only",
        reads_without_asking: true,
        tried: true,
        patience: Patience::Call(Duration::from_secs(45)),
    },
    // From its documentation of 2026-12-31, and never run here. Google allows
    // the unmodified program behind another interface over ACP (its FAQ).
    Engine {
        id: "antigravity",
        name: "Antigravity",
        maker: "Google",
        program: "agy",
        // As the ACP registry starts it.
        args: &["acp", "--process-per-session"],
        behind: None,
        install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        docs: "https://antigravity.google/docs/ide/extensions/acp",
        ask_mode: "default",
        reads_without_asking: false,
        tried: false,
        // It gives each call 180 seconds.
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
    pub tried: bool,
}
