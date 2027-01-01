//! Who decides, and when. Reads run. A change waits for the student, shown as
//! the change itself. The call waits with it, but not for ever: engines give
//! up on a tool after a minute, so past `Patience` the agent is told to end
//! its turn while the card stays open. An answer that comes later still
//! counts, and what came of it is reported as an event, to be told to the
//! agent in a message (DocGit's rule).
use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

use super::preview::{self, Preview};
use super::scope::{Args, Guard};
use crate::mcp::bridge::McpBridge;

pub type Outcome = Result<Value, Value>;

/// How many texts the agent was shown are kept, to show its edits against.
const REMEMBERED: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Group {
    Read,
    /// Covered by *Allow for this chat*.
    Change,
    /// Asked about every time.
    Always,
    /// Spends the student's own API key. Off unless the chat allows it.
    Spend {
        writes: bool,
    },
}

/// `None` for a tool nobody has sorted yet, which is then refused.
pub fn group(tool: &str) -> Option<Group> {
    Some(match tool {
        "get_app_state" | "list_courses" | "list_tags" | "list_notes" | "search_notes"
        | "read_note" | "list_tasks" | "list_annotations" | "read_attachment" | "list_versions"
        | "read_version" | "find_mentions" | "find_related" => Group::Read,
        "create_note" | "update_note" | "restore_notes" | "archive_notes" | "link_mentions"
        | "manage_tags" | "create_course" | "organize" | "create_task" | "update_task"
        | "complete_task" | "link_task_note" => Group::Change,
        "trash_notes" | "merge_notes" | "export_notes" => Group::Always,
        "define" | "review_lecture" => Group::Spend { writes: false },
        "generate_flashcards" | "synthesize_notes" | "visualize_note" => {
            Group::Spend { writes: true }
        }
        _ => return None,
    })
}

/// Calls that make something and carry no revision, so that sending one twice
/// makes two. Vibe writes programs that call the tools, and says that such a
/// program may be run again from its start.
const MAKES: [&str; 6] = [
    "create_note",
    "create_task",
    "create_course",
    "organize",
    "export_notes",
    "synthesize_notes",
];

#[derive(Clone, Copy, Debug)]
pub struct Rules {
    /// The student's global MCP setting, which wins over a chat's.
    pub read_only: bool,
    pub may_spend: bool,
}

/// How long an engine waits for one of our tools.
#[derive(Clone, Copy, Debug)]
pub enum Patience {
    /// Each call has its own clock.
    Call(Duration),
    /// One clock for all the calls of a program, and a connection per program.
    Connection(Duration),
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Once,
    /// Every ordinary change for the rest of the chat. Means `Once` on a card
    /// that is always asked about.
    Chat,
    No,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    pub tool: String,
    /// *Allow for this chat* is not offered.
    pub always: bool,
    pub change: Preview,
}

#[derive(Clone, Debug)]
pub enum Event {
    /// The student has to answer.
    Asked(Card),
    /// The agent no longer waits, but the card stays open.
    Late(String),
    /// Made under *Allow for this chat*: shown after the fact.
    Allowed(Card),
    /// How a card, or an allowed change, ended.
    Settled {
        id: String,
        /// The agent was told to stop waiting and does not know this yet.
        late: bool,
        outcome: Outcome,
    },
}

struct Pending {
    answer: oneshot::Sender<Decision>,
    always: bool,
    late: Arc<AtomicBool>,
}

#[derive(Clone)]
struct Call {
    id: String,
    outcome: watch::Receiver<Option<Outcome>>,
}

#[derive(Default)]
struct State {
    closed: bool,
    changes_allowed: bool,
    counter: u64,
    pending: HashMap<String, Pending>,
    /// By tool and arguments: under way, or finished this turn and not to be
    /// done twice.
    calls: HashMap<String, Call>,
    refused: HashSet<String>,
    read: VecDeque<(String, String, Value)>,
}

pub struct Desk {
    guard: Guard,
    bridge: Arc<McpBridge>,
    rules: Rules,
    patience: Patience,
    events: mpsc::UnboundedSender<Event>,
    state: Mutex<State>,
}

fn refusal(code: &str, message: &str, recoverable: bool) -> Value {
    json!({"code":code,"message":message,"recoverable":recoverable})
}

fn closed() -> Value {
    refusal(
        "CHAT_CLOSED",
        "This chat has ended. Nothing was changed.",
        false,
    )
}

fn refused() -> Value {
    refusal(
        "STUDENT_REFUSED",
        "The student said no, and nothing was changed. Do not retry or look for another way; ask what they would like instead.",
        false,
    )
}

fn waiting() -> Value {
    refusal(
        "WAITING_FOR_STUDENT",
        "The student has not answered yet, and nothing was changed. End your turn now with one short sentence. NotaBene will tell you the answer in a message.",
        false,
    )
}

/// SQLite work off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Value> + Send + 'static,
) -> Result<T, Value> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|_| Err(refusal("internal_error", "The call failed.", false)))
}

impl Desk {
    pub fn new(
        guard: Guard,
        bridge: Arc<McpBridge>,
        rules: Rules,
        patience: Patience,
    ) -> (Arc<Self>, mpsc::UnboundedReceiver<Event>) {
        let (events, heard) = mpsc::unbounded_channel();
        let desk = Self {
            guard,
            bridge,
            rules,
            patience,
            events,
            state: Mutex::default(),
        };
        (Arc::new(desk), heard)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the agent should be told of this tool at all.
    pub fn offers(&self, tool: &str) -> bool {
        match group(tool) {
            None => false,
            Some(Group::Read) => true,
            Some(Group::Spend { .. }) => self.rules.may_spend && !self.rules.read_only,
            Some(_) => !self.rules.read_only,
        }
    }

    /// The student's answer. `false` when that card is no longer open.
    pub fn answer(&self, id: &str, decision: Decision) -> bool {
        let mut state = self.state();
        let Some(card) = state.pending.remove(id) else {
            return false;
        };
        if decision == Decision::Chat && !card.always {
            state.changes_allowed = true;
            // The others waiting are what was just allowed.
            let covered: Vec<String> = state
                .pending
                .iter()
                .filter(|(_, other)| !other.always)
                .map(|(id, _)| id.clone())
                .collect();
            for id in covered {
                if let Some(other) = state.pending.remove(&id) {
                    let _ = other.answer.send(Decision::Once);
                }
            }
        }
        card.answer.send(decision).is_ok()
    }

    /// The agent's turn is over. Cards it stopped waiting for stay open.
    pub fn end_turn(&self) {
        let mut state = self.state();
        state
            .calls
            .retain(|_, call| call.outcome.borrow().is_none());
        state.refused.clear();
    }

    /// *Stop*: every open card goes, as a no.
    pub fn withdraw(&self) {
        self.state().pending.clear();
        self.end_turn();
    }

    pub fn close(&self) {
        self.state().closed = true;
        self.withdraw();
    }

    fn tell(&self, event: Event) {
        let _ = self.events.send(event);
    }

    /// One tool call from start to finish. `run` makes it, through the same
    /// server an outside client reaches.
    pub async fn serve<F, R>(
        self: &Arc<Self>,
        tool: &str,
        args: Args,
        connected: Instant,
        run: F,
    ) -> Outcome
    where
        F: FnOnce(Args) -> R + Send + 'static,
        R: Future<Output = Outcome> + Send + 'static,
    {
        if self.state().closed {
            return Err(closed());
        }
        let Some(group) = group(tool) else {
            return Err(refusal("UNKNOWN_TOOL", "NotaBene has no such tool.", false));
        };
        if group != Group::Read && self.rules.read_only {
            return Err(refusal(
                "PAIRING_READ_ONLY",
                "Agents may only read this library: the student set that in NotaBene's settings. Nothing was changed.",
                false,
            ));
        }
        if matches!(group, Group::Spend { .. }) && !self.rules.may_spend {
            return Err(refusal(
                "SPENDING_OFF",
                "This tool spends the student's own API key, and they have not turned that on for this chat. Do the work yourself instead.",
                false,
            ));
        }
        if matches!(group, Group::Read | Group::Spend { writes: false }) {
            return self.look(tool.to_owned(), args, run).await;
        }

        let key = format!("{tool} {}", Value::Object(args.clone()));
        let call = {
            let mut state = self.state();
            if state.refused.contains(&key) {
                return Err(refused());
            }
            if let Some(call) = state.calls.get(&key) {
                if let Some(outcome) = call.outcome.borrow().as_ref() {
                    return outcome.clone().map(already_done);
                }
                if state
                    .pending
                    .get(&call.id)
                    .is_some_and(|card| card.late.load(Ordering::Relaxed))
                {
                    return Err(waiting());
                }
                call.clone()
            } else {
                state.counter += 1;
                let (done, outcome) = watch::channel(None);
                let call = Call {
                    id: format!("change-{}", state.counter),
                    outcome,
                };
                state.calls.insert(key.clone(), call.clone());
                let (desk, tool, id) = (self.clone(), tool.to_owned(), call.id.clone());
                // A task of its own, so that it outlives an agent that stops
                // waiting for the student.
                tokio::spawn(async move {
                    let outcome = desk.change(&id, &key, &tool, group, args, run).await;
                    if outcome.is_err() || !MAKES.contains(&tool.as_str()) {
                        desk.state().calls.remove(&key);
                    }
                    let _ = done.send(Some(outcome));
                });
                call
            }
        };
        self.wait(call, connected).await
    }

    async fn look<F, R>(&self, tool: String, mut args: Args, run: F) -> Outcome
    where
        F: FnOnce(Args) -> R,
        R: Future<Output = Outcome>,
    {
        let asked = args.clone();
        let (guard, name) = (self.guard.clone(), tool.clone());
        let args = blocking(move || guard.enter(&name, &mut args).map(|()| args)).await?;
        let mut value = run(args).await?;
        if tool == "read_note" {
            self.remember(&value).await;
        }
        let guard = self.guard.clone();
        blocking(move || guard.leave(&tool, &asked, &mut value).map(|()| value)).await
    }

    /// Keep the text an agent was shown, if the library still has it.
    async fn remember(&self, shown: &Value) {
        let (Some(id), Some(at)) = (shown["id"].as_str(), shown["updatedAt"].as_str()) else {
            return;
        };
        let (store, wanted) = (self.guard.store.clone(), id.to_owned());
        let note = blocking(move || Ok(crate::db::notes::get(&store, &wanted).ok().flatten()));
        let Ok(Some(note)) = note.await else { return };
        if note.updated_at == at {
            let mut state = self.state();
            state
                .read
                .retain(|(seen, when, _)| seen != id || when != at);
            state.read.push_back((id.into(), at.into(), note.doc));
            if state.read.len() > REMEMBERED {
                state.read.pop_front();
            }
        }
    }

    async fn change<F, R>(
        self: &Arc<Self>,
        id: &str,
        key: &str,
        tool: &str,
        group: Group,
        args: Args,
        run: F,
    ) -> Outcome
    where
        F: FnOnce(Args) -> R,
        R: Future<Output = Outcome>,
    {
        // What the student typed last belongs in what the card compares with.
        if let Some(note) = args.get("noteId").and_then(Value::as_str) {
            self.bridge.flush_editor(note).await;
        }
        let asked = args.clone();
        let (desk, name) = (self.clone(), tool.to_owned());
        let (args, change) = blocking(move || {
            let mut args = args;
            desk.guard.enter(&name, &mut args)?;
            let change = preview::preview(
                &desk.guard.store,
                &name,
                &mut args,
                |note| desk.bridge.holds(note),
                |note, at| {
                    let state = desk.state();
                    let mut read = state.read.iter();
                    read.find(|(seen, when, _)| seen == note && when == at)
                        .map(|(_, _, doc)| doc.clone())
                },
            )?;
            Ok((args, change))
        })
        .await?;

        let always = group == Group::Always;
        let card = Card {
            id: id.into(),
            tool: tool.into(),
            always,
            change,
        };
        let late = Arc::new(AtomicBool::new(false));
        let asking = {
            let mut state = self.state();
            if state.closed {
                return Err(closed());
            }
            if !always && state.changes_allowed {
                self.tell(Event::Allowed(card));
                None
            } else {
                let (answer, heard) = oneshot::channel();
                let pending = Pending {
                    answer,
                    always,
                    late: late.clone(),
                };
                state.pending.insert(id.into(), pending);
                self.tell(Event::Asked(card));
                Some(heard)
            }
        };
        if let Some(heard) = asking {
            let decision = heard.await;
            let refusal = match decision {
                Ok(Decision::No) => {
                    self.state().refused.insert(key.into());
                    Some(refused())
                }
                Ok(_) => None,
                Err(_) => Some(refusal(
                    "STOPPED",
                    "The student stopped this, and nothing was changed.",
                    false,
                )),
            };
            if let Some(error) = refusal {
                self.settle(id, &late, &Err(error.clone()));
                return Err(error);
            }
        }

        let outcome = self.carry_out(tool, asked, args, run).await;
        self.settle(id, &late, &outcome);
        outcome
    }

    /// The library may have changed while the card was open: the scope is
    /// checked again here, and the revisions by the write itself.
    async fn carry_out<F, R>(&self, tool: &str, asked: Args, args: Args, run: F) -> Outcome
    where
        F: FnOnce(Args) -> R,
        R: Future<Output = Outcome>,
    {
        if self.state().closed {
            return Err(closed());
        }
        let (guard, name) = (self.guard.clone(), tool.to_owned());
        let mut again = args.clone();
        blocking(move || guard.enter(&name, &mut again)).await?;
        let mut value = run(args).await?;
        let (guard, name) = (self.guard.clone(), tool.to_owned());
        blocking(move || guard.leave(&name, &asked, &mut value).map(|()| value)).await
    }

    fn settle(&self, id: &str, late: &AtomicBool, outcome: &Outcome) {
        self.tell(Event::Settled {
            id: id.into(),
            late: late.load(Ordering::Relaxed),
            outcome: outcome.clone(),
        });
    }

    async fn wait(&self, mut call: Call, connected: Instant) -> Outcome {
        let until = match self.patience {
            Patience::Call(time) => Instant::now() + time,
            Patience::Connection(time) => connected + time,
        };
        let mut until = until;
        loop {
            let finished = call.outcome.wait_for(|outcome| outcome.is_some());
            if let Ok(done) = tokio::time::timeout_at(until, finished).await {
                return done.map_or_else(
                    |_| Err(closed()),
                    |done| done.clone().expect("waited until it was there"),
                );
            }
            if let Some(card) = self.state().pending.get(&call.id) {
                if !card.late.swap(true, Ordering::Relaxed) {
                    self.tell(Event::Late(call.id.clone()));
                }
                return Err(waiting());
            }
            // Not asked yet, or answered and being made: both are short, and
            // ours to finish.
            until = Instant::now() + Duration::from_millis(200);
        }
    }
}

fn already_done(mut value: Value) -> Value {
    if let Some(fields) = value.as_object_mut() {
        fields.insert("alreadyDone".into(), json!(true));
    }
    value
}
