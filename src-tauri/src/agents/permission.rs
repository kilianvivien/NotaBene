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

use notabene_core::note::undo::run::{RunJournal, RunMade, RunSeen, Watch};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

use super::context;
use super::preview::{self, Named, Preview};
use super::scope::{Args, Guard, Scope};
use crate::mcp::bridge::McpBridge;

pub type Outcome = Result<Value, Value>;

/// How many texts the agent was shown are kept, to show its edits against.
const REMEMBERED: usize = 16;

/// Open cards at once. More than that is a program gone wrong.
const MOST_CARDS: usize = 30;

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

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpDecision"))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Once,
    /// Every ordinary change for the rest of the chat. Means `Once` on a card
    /// that is always asked about.
    Chat,
    No,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpCard"))]
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    /// The turn it belongs to, also when it is answered after that.
    #[serde(skip)]
    pub run_id: String,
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
    /// The agent was shown something. Only a note it read has a name.
    Read { tool: String, note: Option<Named> },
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
    run_id: String,
    outcome: watch::Receiver<Option<Outcome>>,
}

#[derive(Default)]
struct State {
    closed: bool,
    changes_allowed: bool,
    /// The student turned changes off while the chat was open.
    locked: bool,
    counter: u64,
    pending: HashMap<String, Pending>,
    /// By tool and arguments: under way, or finished this turn and not to be
    /// done twice.
    calls: HashMap<String, Call>,
    refused: HashSet<String>,
    read: VecDeque<(String, String, Value)>,
    /// The turn under way, and what each one changed, for its undo.
    turn: String,
    journals: HashMap<String, RunJournal>,
}

pub struct Desk {
    /// Changes with a message. A call keeps the one it was made under, so that
    /// a card answered later is still the card that was shown.
    guard: Mutex<Guard>,
    bridge: Arc<McpBridge>,
    rules: Rules,
    patience: Patience,
    events: mpsc::UnboundedSender<Event>,
    state: Mutex<State>,
    /// One change at a time, so that what is read before and after it is its
    /// own doing.
    writing: tokio::sync::Mutex<()>,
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

fn reads_only() -> Value {
    refusal(
        "PAIRING_READ_ONLY",
        "Agents may only read this library: the student set that in NotaBene's settings. Nothing was changed.",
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
            guard: Mutex::new(guard),
            bridge,
            rules,
            patience,
            events,
            state: Mutex::default(),
            writing: tokio::sync::Mutex::default(),
        };
        (Arc::new(desk), heard)
    }

    fn guard(&self) -> Guard {
        let guard = self.guard.lock().unwrap_or_else(PoisonError::into_inner);
        guard.clone()
    }

    pub fn set_scope(&self, scope: Scope) {
        let mut guard = self.guard.lock().unwrap_or_else(PoisonError::into_inner);
        if guard.is_wider(&scope) {
            self.state().changes_allowed = false;
        }
        *guard = guard.within(scope);
    }

    pub fn read_only(&self, read_only: bool) {
        self.state().locked = read_only;
    }

    fn reads_only(&self) -> bool {
        self.rules.read_only || self.state().locked
    }

    /// What the chat may reach now, in words.
    pub async fn described(&self) -> String {
        let guard = self.guard();
        blocking(move || Ok(context::describe(&guard.store, guard.scope())))
            .await
            .unwrap_or_default()
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the agent should be told of this tool at all.
    pub fn offers(&self, tool: &str) -> bool {
        match group(tool) {
            None => false,
            Some(Group::Read) => true,
            Some(Group::Spend { .. }) => self.rules.may_spend && !self.reads_only(),
            Some(_) => !self.reads_only(),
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

    pub fn begin_turn(&self, run_id: &str) {
        self.state().turn = run_id.into();
    }

    pub fn journal(&self, run_id: &str) -> Option<RunJournal> {
        let state = self.state();
        let open = state
            .calls
            .values()
            .any(|call| call.run_id == run_id && call.outcome.borrow().is_none());
        (!open).then(|| state.journals.get(run_id).cloned().unwrap_or_default())
    }

    /// What every turn changed so far, to be kept with the chat.
    pub fn journals(&self) -> HashMap<String, RunJournal> {
        self.state().journals.clone()
    }

    /// Go on from an earlier conversation: its turns can be undone, and what
    /// it made can still be reached. `from` keeps the names of new cards apart
    /// from those of old ones.
    pub fn restore(&self, journals: HashMap<String, RunJournal>, from: u64) {
        for journal in journals.values() {
            let made = &journal.undo_journal;
            self.guard()
                .made_before(&made.created_note_ids, &made.created_task_ids);
        }
        let mut state = self.state();
        state.journals = journals;
        state.counter = from;
    }

    pub fn forget(&self, run_id: &str) {
        self.state().journals.remove(run_id);
    }

    pub fn idle(&self) -> bool {
        let state = self.state();
        let mut calls = state.calls.values();
        calls.all(|call| call.outcome.borrow().is_some())
    }

    pub async fn open_note(&self, id: &str) -> Option<(String, String)> {
        self.bridge.flush_editor(id).await;
        let (guard, id) = (self.guard(), id.to_owned());
        let note = blocking(move || {
            Ok(guard
                .note(&id)?
                .then(|| crate::db::notes::get(&guard.store, &id)))
        });
        let note = note.await.ok()??.ok()??;
        Some((note.title, note.updated_at))
    }

    /// The agent's turn is over. Cards it stopped waiting for stay open, and
    /// what comes of them has to be told to it. An engine may end its turn
    /// while a call is still under way: Codex does when a program of its takes
    /// long.
    pub fn end_turn(&self) {
        let mut state = self.state();
        for (id, card) in &state.pending {
            if !card.late.swap(true, Ordering::Relaxed) {
                self.tell(Event::Late(id.clone()));
            }
        }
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
        F: FnOnce(Args, String) -> R + Send + 'static,
        R: Future<Output = Outcome> + Send + 'static,
    {
        if self.state().closed {
            return Err(closed());
        }
        let Some(group) = group(tool) else {
            return Err(refusal("UNKNOWN_TOOL", "NotaBene has no such tool.", false));
        };
        if group != Group::Read && self.reads_only() {
            return Err(reads_only());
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
                    // A card answered after its turn is still that turn's.
                    run_id: state.turn.clone(),
                    outcome,
                };
                state.calls.insert(key.clone(), call.clone());
                let (desk, tool, made) = (self.clone(), tool.to_owned(), call.clone());
                // A task of its own, so that it outlives an agent that stops
                // waiting for the student.
                tokio::spawn(async move {
                    let outcome = desk.change(&made, &key, &tool, group, args, run).await;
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
        F: FnOnce(Args, String) -> R,
        R: Future<Output = Outcome>,
    {
        let asked = args.clone();
        let within = self.guard();
        let (guard, name) = (within.clone(), tool.clone());
        let args = blocking(move || guard.enter(&name, &mut args).map(|()| args)).await?;
        let turn = self.state().turn.clone();
        let mut value = run(args, turn).await?;
        if tool == "read_note" {
            self.remember(&value).await;
        }
        let (guard, name) = (within, tool.clone());
        let value =
            blocking(move || guard.leave(&name, &asked, &mut value).map(|()| value)).await?;
        let named = |field: &str| value[field].as_str().map(String::from);
        let note = (tool == "read_note")
            .then(|| {
                Some(Named {
                    id: named("id")?,
                    title: named("title")?,
                })
            })
            .flatten();
        self.tell(Event::Read { tool, note });
        Ok(value)
    }

    /// Keep the text an agent was shown, if the library still has it.
    async fn remember(&self, shown: &Value) {
        let (Some(id), Some(at)) = (shown["id"].as_str(), shown["updatedAt"].as_str()) else {
            return;
        };
        let (store, wanted) = (self.guard().store, id.to_owned());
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
        call: &Call,
        key: &str,
        tool: &str,
        group: Group,
        args: Args,
        run: F,
    ) -> Outcome
    where
        F: FnOnce(Args, String) -> R,
        R: Future<Output = Outcome>,
    {
        let id = call.id.as_str();
        // What the student typed last belongs in what the card compares with.
        if let Some(note) = args.get("noteId").and_then(Value::as_str) {
            self.bridge.flush_editor(note).await;
        }
        let asked = args.clone();
        let within = self.guard();
        let (desk, guard, name) = (self.clone(), within.clone(), tool.to_owned());
        let (args, change) = blocking(move || {
            let mut args = args;
            guard.enter(&name, &mut args)?;
            let change = preview::preview(
                &guard.store,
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
            run_id: call.run_id.clone(),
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
            } else if state.pending.len() >= MOST_CARDS {
                return Err(refusal(
                    "TOO_MANY_WAITING",
                    "Too many changes are waiting for the student already, and nothing was changed. End your turn. Next time, change several things with one call.",
                    false,
                ));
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

        let outcome = self
            .carry_out(tool, &call.run_id, within, asked, args, run)
            .await;
        self.settle(id, &late, &outcome);
        outcome
    }

    /// The library may have changed while the card was open: the scope is
    /// checked again here, and the revisions by the write itself.
    async fn carry_out<F, R>(
        &self,
        tool: &str,
        run_id: &str,
        within: Guard,
        asked: Args,
        args: Args,
        run: F,
    ) -> Outcome
    where
        F: FnOnce(Args, String) -> R,
        R: Future<Output = Outcome>,
    {
        let _alone = self.writing.lock().await;
        if self.state().closed {
            return Err(closed());
        }
        if self.reads_only() {
            return Err(reads_only());
        }
        let (guard, name) = (within.clone(), tool.to_owned());
        let mut again = args.clone();
        blocking(move || guard.enter(&name, &mut again)).await?;

        let watch = Watch::new(tool, &Value::Object(args.clone()));
        let before = self.observe(run_id, &watch).await?;
        let result = run(args, run_id.into()).await;
        // Also when it failed: a step may have been written before that.
        let made = result.as_ref().ok().and_then(made_by);
        match self.observe(run_id, &watch).await {
            Ok(after) => {
                let mut state = self.state();
                let journal = state.journals.entry(run_id.into()).or_default();
                journal.record(tool, before, after, made);
            }
            Err(_) if result.is_err() => {}
            Err(error) => return Err(error),
        }

        let mut value = result?;
        self.remember(&value).await;
        let (guard, name) = (within, tool.to_owned());
        blocking(move || {
            guard
                .leave(&name, &asked, &mut value)
                .map(|()| receipt(value))
        })
        .await
    }

    async fn observe(&self, run_id: &str, watch: &Watch) -> Result<RunSeen, Value> {
        let (store, run_id, watch) = (self.guard().store, run_id.to_owned(), watch.clone());
        blocking(move || {
            crate::db::runs::observe(&store, &run_id, &watch)
                .map_err(|error| refusal("storage_failed", &error.to_string(), false))
        })
        .await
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

/// The note or task a call answered with. The journal knows which tools make
/// one.
fn made_by(value: &Value) -> Option<RunMade> {
    serde_json::from_value(value.clone()).ok()
}

/// How much of a note's text a receipt shows at each end.
const EDGE: usize = 700;

/// A change answers with how the note now stands, not with the whole of it: a
/// long note would fill the engine's context with what it just wrote. The
/// in-app agent's rule (`noteReceipt` in `lib/ai/agent.ts`).
fn receipt(value: Value) -> Value {
    let Some(text) = value["plainText"].as_str() else {
        return value;
    };
    let length = text.chars().count();
    let mut short = json!({
        "saved": true,
        "characters": length,
        "note": "Saved. This is the note as it now stands; use updatedAt for the next change to it. No need to read it again to check.",
    });
    for field in [
        "id",
        "title",
        "updatedAt",
        "courseId",
        "sectionId",
        "tagIds",
        "archived",
        "imageDrawingWarnings",
    ] {
        if let Some(found) = value.get(field) {
            short[field] = found.clone();
        }
    }
    if length <= EDGE * 2 {
        short["text"] = json!(text);
    } else {
        short["opening"] = json!(text.chars().take(EDGE).collect::<String>());
        short["ending"] = json!(text.chars().skip(length - EDGE).collect::<String>());
    }
    short
}

fn already_done(mut value: Value) -> Value {
    if let Some(fields) = value.as_object_mut() {
        fields.insert("alreadyDone".into(), json!(true));
    }
    value
}
