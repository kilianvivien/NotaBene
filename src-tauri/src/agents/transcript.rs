//! What a chat looks like: the engine's updates and NotaBene's own cards, as
//! lines. No process, no protocol types and no clock, so it can be tested on
//! recorded messages. The chat's token is taken out of everything the engine
//! writes before it is kept.
use std::collections::{BTreeMap, HashMap};

use notabene_core::note::undo::run::{Kept, Restored};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::permission::{group, Card};
use super::preview::Named;

/// Enough for any answer. What is beyond is dropped and said to be.
const LONGEST_TEXT: usize = 200_000;
const LONGEST_TITLE: usize = 300;
/// An engine that goes on past this many lines is no longer listed.
const MOST_LINES: usize = 5_000;
/// All that the engine said in one sitting, in bytes.
const MOST_TEXT: usize = 16 * 1024 * 1024;
/// The calls of one turn that are followed.
const MOST_CALLS: usize = 2_000;

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpProgress"))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Progress {
    Running,
    Done,
    Failed,
    /// The turn or the engine ended first.
    Stopped,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpAnswer"))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    /// The student has to answer.
    Open,
    /// They still can, but the agent no longer waits.
    Late,
    /// Said yes, or allowed for the whole chat, and being made.
    Allowed,
    Done,
    /// Said yes, and it could not be made.
    Failed,
    Refused,
    /// Nobody answered in time, or the turn was stopped.
    Withdrawn,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpNotice"))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Notice {
    Stopped,
    /// The engine ended its turn because the student said no to it.
    Refused,
    /// The engine reached its own limit for one turn.
    Limit,
    /// The engine's model declined to go on.
    Declined,
    /// The turn failed. `detail` is what the engine said.
    Failed,
    /// The agent is being told of an answer it had stopped waiting for.
    Told,
    /// The engine no longer has the conversation. It is given the end of it.
    Forgotten,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpStep"))]
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Step {
    pub text: String,
    pub status: String,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpBody"))]
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Body {
    Student {
        text: String,
    },
    Agent {
        text: String,
    },
    Thought {
        text: String,
    },
    /// The engine's own plan, which NotaBene has not checked.
    Plan {
        steps: Vec<Step>,
    },
    /// One of the engine's own tools.
    Tool {
        title: String,
        progress: Progress,
    },
    /// The engine asks to use one of its own tools, this once.
    Ask {
        ask: String,
        title: String,
        /// The exact command, path or input.
        detail: String,
        /// `detail` is not all of it.
        cut: bool,
        answer: Answer,
    },
    /// The agent was shown something from the library.
    Read {
        tool: String,
        note: Option<Named>,
    },
    /// A change to the library.
    Change {
        card: Card,
        answer: Answer,
        /// Why it could not be made, as a code.
        error: Option<String>,
    },
    Notice {
        notice: Notice,
        detail: String,
    },
    /// The student undid the turn `undone`.
    Undone {
        undone: String,
        /// `None` in a chat kept before this was counted.
        #[serde(default)]
        restored: Option<Restored>,
        kept: Vec<Kept>,
    },
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpLine"))]
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    #[cfg_attr(test, ts(type = "number"))]
    pub id: u64,
    /// The turn it belongs to: what an undo goes by.
    pub run_id: Option<String>,
    pub body: Body,
}

pub struct Transcript {
    engine: &'static str,
    alias: String,
    token: String,
    lines: BTreeMap<u64, Line>,
    changed: BTreeMap<u64, ()>,
    next: u64,
    /// What the engine has said of its calls in this turn, by their ids, and
    /// the line each one is shown on.
    calls: HashMap<String, (Map<String, Value>, Option<u64>)>,
    said: usize,
}

/// The first `most` characters, and whether that left any out.
fn cut(text: &str, most: usize) -> (String, bool) {
    match text.char_indices().nth(most) {
        Some((end, _)) => (text[..end].into(), true),
        None => (text.into(), false),
    }
}

fn progress(call: &Map<String, Value>) -> Progress {
    match call.get("status").and_then(Value::as_str) {
        Some("completed") => Progress::Done,
        Some("failed") => Progress::Failed,
        _ => Progress::Running,
    }
}

impl Transcript {
    pub fn new(engine: &'static str, alias: &str, token: &str) -> Self {
        Self {
            engine,
            alias: alias.into(),
            token: token.into(),
            lines: BTreeMap::new(),
            changed: BTreeMap::new(),
            next: 1,
            calls: HashMap::new(),
            said: 0,
        }
    }

    /// Go on from an earlier conversation.
    pub fn restore(&mut self, lines: Vec<Line>) {
        self.next = lines.iter().map(|line| line.id).max().unwrap_or(0) + 1;
        self.lines = lines.into_iter().map(|line| (line.id, line)).collect();
    }

    /// The number of the next line, which no earlier one has.
    pub fn next(&self) -> u64 {
        self.next
    }

    pub fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    /// The end of what was said, for an engine that has forgotten it.
    pub fn recalled(&self, most: usize) -> String {
        let said: Vec<String> = self
            .lines
            .values()
            .filter_map(|line| match &line.body {
                Body::Student { text } => Some(format!("Student: {text}")),
                Body::Agent { text } => Some(format!("You: {text}")),
                _ => None,
            })
            .collect();
        let said = said.join("\n");
        let skip = said.chars().count().saturating_sub(most);
        said.chars().skip(skip).collect()
    }

    pub fn lines(&self) -> Vec<Line> {
        self.lines.values().cloned().collect()
    }

    /// The lines that are new or different since this was last asked.
    pub fn take_changed(&mut self) -> Vec<Line> {
        let changed = std::mem::take(&mut self.changed);
        changed
            .keys()
            .filter_map(|id| self.lines.get(id).cloned())
            .collect()
    }

    pub fn has_changed(&self) -> bool {
        !self.changed.is_empty()
    }

    pub fn add(&mut self, run_id: Option<&str>, body: Body) -> u64 {
        let id = self.next;
        self.next += 1;
        let run_id = run_id.map(String::from);
        self.lines.insert(id, Line { id, run_id, body });
        self.changed.insert(id, ());
        id
    }

    pub fn edit(&mut self, id: u64, edit: impl FnOnce(&mut Body)) {
        if let Some(line) = self.lines.get_mut(&id) {
            edit(&mut line.body);
            self.changed.insert(id, ());
        }
    }

    fn clean(&self, text: &str) -> String {
        if self.token.is_empty() {
            return text.into();
        }
        text.replace(&self.token, "•••")
    }

    fn full(&self) -> bool {
        self.lines.len() >= MOST_LINES || self.said >= MOST_TEXT
    }

    fn say(&mut self, run_id: &str, text: &str, thought: bool) {
        if self.full() {
            return;
        }
        self.said += text.len();
        let last = self.lines.values().next_back();
        let joined = last.and_then(|line| match &line.body {
            Body::Agent { text } if !thought => Some((line.id, text)),
            Body::Thought { text } if thought => Some((line.id, text)),
            _ => None,
        });
        // Cleaned as a whole, for a token that came in two parts.
        let (id, text) = match joined {
            Some((id, before)) => (Some(id), self.clean(&format!("{before}{text}"))),
            None => (None, self.clean(text)),
        };
        let (text, _) = cut(&text, LONGEST_TEXT);
        let body = if thought {
            Body::Thought { text }
        } else {
            Body::Agent { text }
        };
        match id {
            Some(id) => self.edit(id, |line| *line = body),
            None => {
                self.add(Some(run_id), body);
            }
        }
    }

    /// One `session/update`, as the engine sent it.
    pub fn update(&mut self, run_id: &str, update: &Value) {
        match update["sessionUpdate"].as_str().unwrap_or_default() {
            kind @ ("agent_message_chunk" | "agent_thought_chunk") => {
                if let Some(text) = update["content"]["text"].as_str() {
                    if !text.is_empty() {
                        self.say(run_id, text, kind == "agent_thought_chunk");
                    }
                }
            }
            "tool_call" | "tool_call_update" => self.call(run_id, update),
            "plan" => {
                let entries = update["entries"].as_array().into_iter().flatten();
                let steps = entries
                    .take(100)
                    .map(|entry| Step {
                        text: self.title(entry["content"].as_str().unwrap_or_default()),
                        status: entry["status"].as_str().unwrap_or("pending").into(),
                    })
                    .collect();
                let this_turn = self.lines.values().rev().find(|line| {
                    line.run_id.as_deref() == Some(run_id) && matches!(line.body, Body::Plan { .. })
                });
                match this_turn.map(|line| line.id) {
                    Some(id) => self.edit(id, |body| *body = Body::Plan { steps }),
                    None => {
                        self.add(Some(run_id), Body::Plan { steps });
                    }
                }
            }
            _ => {}
        }
    }

    fn title(&self, text: &str) -> String {
        cut(&self.clean(text), LONGEST_TITLE).0
    }

    /// What is known of a call, with what `said` adds.
    fn known(&self, said: &Value) -> (String, Map<String, Value>) {
        let id = said["toolCallId"].as_str().unwrap_or_default().to_owned();
        let mut call = self
            .calls
            .get(&id)
            .map(|(call, _)| call.clone())
            .unwrap_or_default();
        for field in ["title", "name", "status", "rawInput"] {
            if !said[field].is_null() {
                call.insert(field.into(), said[field].clone());
            }
        }
        if let Some(meta) = said["_meta"].as_object() {
            let all = call
                .entry("_meta")
                .or_insert_with(|| Value::Object(Map::new()));
            if let Some(all) = all.as_object_mut() {
                all.extend(meta.clone());
            }
        }
        (id, call)
    }

    fn name_of(&self, call: &Map<String, Value>) -> String {
        let name = ["title", "name"]
            .iter()
            .find_map(|field| call.get(*field)?.as_str().filter(|text| !text.is_empty()));
        self.title(name.unwrap_or("…"))
    }

    fn call(&mut self, run_id: &str, said: &Value) {
        let (id, call) = self.known(said);
        if self.calls.len() >= MOST_CALLS && !self.calls.contains_key(&id) {
            return;
        }
        let line = self.calls.get(&id).and_then(|(_, line)| *line);
        // Ours are shown by what they did, when they run.
        let ours = self.is_ours(&call);
        let (title, progress) = (self.name_of(&call), progress(&call));
        let line = match line {
            Some(line) => {
                self.edit(line, |body| *body = Body::Tool { title, progress });
                Some(line)
            }
            // An engine may name a call before it says whose tool it is.
            None if ours || self.names_us(&call) || self.full() => None,
            None => Some(self.add(Some(run_id), Body::Tool { title, progress })),
        };
        self.calls.insert(id, (call, line));
    }

    fn names_us(&self, call: &Map<String, Value>) -> bool {
        call.get("_meta")
            .is_some_and(|meta| meta.to_string().contains(&self.alias))
            || call.get("rawInput").is_some_and(|input| {
                input["server"] == self.alias.as_str() || input["serverName"] == self.alias.as_str()
            })
    }

    /// Whether a call is of one of this chat's NotaBene tools. Only fields
    /// that the engine's program writes count, never a title or a command,
    /// which a model could make up. Seen in Vibe 3.2.10 and codex-acp 2.16.1.
    fn is_ours(&self, call: &Map<String, Value>) -> bool {
        let known = |tool: &str| {
            tool.strip_prefix("notabene_")
                .is_some_and(|tool| group(tool).is_some())
        };
        let meta = call.get("_meta").unwrap_or(&Value::Null);
        match self.engine {
            "vibe" => meta["tool_name"].as_str().is_some_and(|name| {
                [format!("mcp_{}.", self.alias), format!("{}_", self.alias)]
                    .iter()
                    .any(|prefix| name.strip_prefix(prefix.as_str()).is_some_and(known))
            }),
            "codex" => {
                let input = call.get("rawInput").unwrap_or(&Value::Null);
                meta["is_mcp_tool_call"] == true
                    && input["server"] == self.alias.as_str()
                    && input["tool"].as_str().is_some_and(known)
            }
            // Nothing says how Antigravity names them. Until it has been seen,
            // its question is shown besides ours: twice, rather than not once.
            _ => false,
        }
    }

    /// Whether a `session/request_permission` is about one of our tools, which
    /// NotaBene's own cards decide on.
    pub fn asks_for_ours(&mut self, request: &Value) -> bool {
        let (id, call) = self.known(&request["toolCall"]);
        if self.engine != "codex" {
            return self.is_ours(&call);
        }
        if request["_meta"]["is_mcp_tool_approval"] != true {
            return false;
        }
        if self.is_ours(&call) {
            return true;
        }
        // A sub-agent, or two calls at once: the question stands alone, and
        // names the server but not the tool, which our own checkpoint knows.
        let ours = call
            .get("rawInput")
            .is_some_and(|input| input["serverName"] == self.alias.as_str());
        if ours {
            // Its end is reported as if it were a call, which needs no line.
            self.calls.insert(id, (call, None));
        }
        ours
    }

    /// A request for one of the engine's own tools, as a card.
    pub fn ask(&mut self, run_id: &str, ask: &str, request: &Value) -> u64 {
        let (_, call) = self.known(&request["toolCall"]);
        let input = call.get("rawInput").unwrap_or(&Value::Null);
        let whole = match input.get("command").unwrap_or(input) {
            Value::Null => String::new(),
            Value::String(text) => text.clone(),
            other => serde_json::to_string_pretty(other).unwrap_or_default(),
        };
        let (detail, cut) = cut(&self.clean(&whole), 20_000);
        let body = Body::Ask {
            ask: ask.into(),
            title: self.name_of(&call),
            detail,
            cut,
            answer: Answer::Open,
        };
        self.add(Some(run_id), body)
    }

    /// Set the answer of a card, wherever it is.
    pub fn answer(&mut self, id: u64, now: Answer) {
        self.edit(id, |body| {
            if let Body::Change { answer, .. } | Body::Ask { answer, .. } = body {
                *answer = now;
            }
        });
    }

    pub fn notice(&mut self, run_id: Option<&str>, notice: Notice, detail: &str) {
        let detail = self.title(detail);
        self.add(run_id, Body::Notice { notice, detail });
    }

    /// The turn is over: nothing of the engine's is under way any more.
    pub fn settle(&mut self) {
        self.calls.clear();
        let running: Vec<u64> = self
            .lines
            .values()
            .filter(|line| {
                matches!(
                    line.body,
                    Body::Tool {
                        progress: Progress::Running,
                        ..
                    } | Body::Ask {
                        answer: Answer::Open,
                        ..
                    }
                )
            })
            .map(|line| line.id)
            .collect();
        for id in running {
            self.edit(id, |body| match body {
                Body::Tool { progress, .. } => *progress = Progress::Stopped,
                Body::Ask { answer, .. } => *answer = Answer::Withdrawn,
                _ => {}
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chat(engine: &'static str) -> Transcript {
        Transcript::new(engine, "nb123", "secret-token")
    }

    fn bodies(chat: &Transcript) -> Vec<Value> {
        let lines = chat.lines();
        lines
            .iter()
            .map(|line| serde_json::to_value(&line.body).unwrap())
            .collect()
    }

    fn says(text: &str) -> Value {
        json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}})
    }

    #[test]
    fn chunks_join_and_the_token_never_stays() {
        let mut chat = chat("vibe");
        for part in ["The key is secret-", "token, and", " that is all."] {
            chat.update("one", &says(part));
        }
        chat.update(
            "one",
            &json!({"sessionUpdate":"tool_call","toolCallId":"a","title":"curl secret-token"}),
        );
        chat.update("one", &says("Done"));
        assert_eq!(
            bodies(&chat),
            [
                json!({"kind":"agent","text":"The key is •••, and that is all."}),
                json!({"kind":"tool","title":"curl •••","progress":"running"}),
                json!({"kind":"agent","text":"Done"}),
            ]
        );
        assert_eq!(chat.take_changed().len(), 3);
        assert!(!chat.has_changed());
        chat.settle();
        assert_eq!(chat.take_changed().len(), 1);
        assert_eq!(bodies(&chat)[1]["progress"], "stopped");
    }

    #[test]
    fn only_what_the_program_writes_makes_a_call_ours() {
        let mut vibe = chat("vibe");
        let asks =
            |chat: &mut Transcript, call: Value| chat.asks_for_ours(&json!({"toolCall":call}));
        for name in ["mcp_nb123.notabene_read_note", "nb123_notabene_read_note"] {
            assert!(asks(
                &mut vibe,
                json!({"toolCallId":"a","_meta":{"tool_name":name}})
            ));
        }
        for call in [
            json!({"toolCallId":"a","title":"mcp_nb123.notabene_read_note"}),
            json!({"toolCallId":"a","rawInput":{"command":"mcp_nb123.notabene_read_note"}}),
            json!({"toolCallId":"a","_meta":{"tool_name":"bash"}}),
            json!({"toolCallId":"a","_meta":{"tool_name":"mcp_other.notabene_read_note"}}),
            json!({"toolCallId":"a","_meta":{"tool_name":"mcp_nb123.notabene_erase"}}),
        ] {
            assert!(!asks(&mut vibe, call.clone()), "{call}");
        }

        let mut codex = chat("codex");
        codex.update(
            "one",
            &json!({"sessionUpdate":"tool_call","toolCallId":"a","title":"Update",
                "rawInput":{"server":"nb123","tool":"notabene_update_note"},
                "_meta":{"is_mcp_tool_call":true}}),
        );
        assert!(bodies(&codex).is_empty(), "shown by its card instead");
        let request = |approval: bool| {
            json!({"toolCall":{"toolCallId":"a"},
                "_meta":{"is_mcp_tool_approval":approval}})
        };
        assert!(codex.asks_for_ours(&request(true)));
        assert!(!codex.asks_for_ours(&request(false)));

        // Not known for Antigravity, so never answered for the student.
        let mut antigravity = chat("antigravity");
        for call in [
            json!({"toolCallId":"a","rawInput":{"ServerName":"nb123","ToolName":"notabene_update_note"}}),
            json!({"toolCallId":"a","_meta":{"tool_name":"mcp_nb123_notabene_update_note"}}),
        ] {
            assert!(!asks(&mut antigravity, call.clone()), "{call}");
        }

        // One that stands alone, as a sub-agent's does.
        let alone = |server: &str, approval: bool| {
            json!({"toolCall":{"toolCallId":"mcp-1","title":"MCP tool call approval",
                "rawInput":{"serverName":server,"description":"Allow it?"}},
                "_meta":{"is_mcp_tool_approval":approval}})
        };
        assert!(!codex.asks_for_ours(&alone("other", true)));
        assert!(!codex.asks_for_ours(&alone("nb123", false)));
        assert!(codex.asks_for_ours(&alone("nb123", true)));
        codex.update(
            "one",
            &json!({"sessionUpdate":"tool_call_update","toolCallId":"mcp-1","status":"completed"}),
        );
        assert!(bodies(&codex).is_empty());
    }

    #[test]
    fn a_card_shows_the_exact_command_and_says_when_it_is_cut() {
        let mut chat = chat("vibe");
        chat.update(
            "one",
            &json!({"sessionUpdate":"tool_call","toolCallId":"a","title":"bash",
                "rawInput":{"command":"rm -rf ~/x"}}),
        );
        chat.ask("one", "ask-1", &json!({"toolCall":{"toolCallId":"a"}}));
        let card = bodies(&chat).pop().unwrap();
        assert_eq!(card["detail"], "rm -rf ~/x");
        assert_eq!(
            (&card["cut"], &card["answer"]),
            (&json!(false), &json!("open"))
        );
        let long = "x".repeat(30_000);
        chat.ask(
            "one",
            "ask-2",
            &json!({"toolCall":{"toolCallId":"b","rawInput":{"command":long}}}),
        );
        assert_eq!(bodies(&chat).pop().unwrap()["cut"], true);
    }

    #[test]
    fn what_a_runaway_engine_says_has_an_end() {
        let mut chat = chat("vibe");
        for id in 0..MOST_CALLS + 10 {
            let call =
                json!({"sessionUpdate":"tool_call","toolCallId":format!("c{id}"),"title":"x"});
            chat.update("run", &call);
        }
        assert_eq!(chat.calls.len(), MOST_CALLS);
        assert_eq!(chat.lines.len(), MOST_CALLS);
        let long = "x".repeat(1024 * 1024);
        for _ in 0..40 {
            chat.update("run", &says(&long));
            chat.update(
                "run",
                &json!({"sessionUpdate":"agent_thought_chunk","content":{"text":long}}),
            );
        }
        assert!(chat.said <= MOST_TEXT + long.len());
        assert!(chat.lines.len() < MOST_CALLS + 40);
    }
}
