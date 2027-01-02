//! One chat with an engine: the handshake, one turn at a time, *Stop*, and
//! what is left when the engine ends. A single task owns the connection and
//! hears everything in order. The window only sends words in and gets lines
//! back, so a turn goes on while it is closed.
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::schema::{
    AuthMethod, AuthenticateRequest, CancelNotification, ContentBlock, HttpHeader,
    InitializeRequest, LoadSessionRequest, McpServer, McpServerHttp, NewSessionRequest,
    PermissionOption, PermissionOptionKind, PromptRequest, RequestPermissionOutcome,
    RequestPermissionRequest, RequestPermissionResponse, ResumeSessionRequest,
    SelectedPermissionOutcome, SessionId, SessionNotification, SetSessionConfigOptionRequest,
    SetSessionModeRequest, StopReason, TextContent,
};
use agent_client_protocol::v1::{ConnectionTo, Responder};
use agent_client_protocol::{Agent, Client};
use futures_util::future::BoxFuture;
use notabene_core::note::undo::run::{Kept, Restored, RunJournal};
use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;

use super::access::ChatAccess;
use super::check::{can_ask, transport, SIGNED_OUT, START};
use super::context::{self, About};
use super::history::{self, Place, Saved};
use super::options::{self, Pick, Setting};
use super::permission::{Decision, Event, Outcome};
use super::process::Process;
use super::registry::Engine;
use super::transcript::{Answer, Body, Line, Notice, Transcript};

/// The student may have to find a password in their browser.
const SIGN_IN: Duration = Duration::from_secs(300);
/// How long a card for one of the engine's own tools stays open.
const ASK: Duration = Duration::from_secs(120);
/// An engine that has not stopped by then is ended.
const GRACE: Duration = Duration::from_secs(10);
/// Parts of an answer are shown together, at a pace the eye can follow.
const PACE: Duration = Duration::from_millis(60);
/// For an engine to change its model.
const CHOOSE: Duration = Duration::from_secs(30);
const MOST_WAITING: usize = 20;
const LONGEST_MESSAGE: usize = 100_000;
/// Open questions about the engine's own tools. More than anybody reads.
const MOST_ASKS: usize = 20;
/// How often a turn under way is written down. One that ends is at once.
const SAVE: Duration = Duration::from_secs(1);
/// What an engine that forgot the conversation is given of it.
const LONGEST_RECALL: usize = 4_000;
/// How long a chat that is left may take to finish a change under way.
const LEAVE: Duration = Duration::from_secs(10);
/// What the agent is told of a change it had stopped waiting for.
const LONGEST_NEWS: usize = 4_000;

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpState"))]
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Starting,
    SignedOut,
    Ready,
    Working,
    Ended,
    /// Read from this Mac. No engine runs until the student says something.
    Saved,
}

/// A way to sign in that the engine carries out itself.
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpSignIn"))]
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SignIn {
    pub id: String,
    pub name: String,
}

/// The chat, or what changed in it: then `lines` are only the new and the
/// different ones. A higher `version` is later.
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpChat"))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub engine: &'static str,
    pub name: &'static str,
    #[cfg_attr(test, ts(type = "number"))]
    pub version: u64,
    pub state: State,
    /// Why it ended, or why signing in did not work. An `ACP_*` code.
    pub error: Option<String>,
    /// It could not be written down, and ends with the app.
    pub unsaved: bool,
    pub sign_in: Vec<SignIn>,
    /// The model and the effort, once the engine has said what it offers.
    pub options: Vec<Setting>,
    /// Messages to be sent when the agent is done.
    pub waiting: Vec<String>,
    pub lines: Vec<Line>,
}

enum Message {
    Student(String, About),
    /// What came of a card the agent had stopped waiting for.
    News(String),
}

struct Shared {
    version: u64,
    state: State,
    error: Option<&'static str>,
    sign_in: Vec<SignIn>,
    options: Vec<Setting>,
    waiting: VecDeque<Message>,
    transcript: Transcript,
    /// The turn under way.
    turn: Option<String>,
    /// Said along with the student's next message, and not before.
    aside: Vec<String>,
    /// The guide, until it has been sent.
    guide: Option<String>,
    /// The state changed, though no line did.
    touched: bool,
    /// The engine's name for the conversation.
    session: Option<String>,
    updated_at: String,
    /// Something is not written down yet.
    stale: bool,
    unsaved: bool,
}

enum Command {
    /// There may be something to send.
    Look,
    Stop,
    SignIn(String),
    Choose(Pick),
    Answer(String, bool),
    Close,
}

pub type Tell = Box<dyn Fn(View) + Send + Sync>;

pub struct Opening {
    pub engine: &'static Engine,
    pub access: ChatAccess,
    pub events: mpsc::UnboundedReceiver<Event>,
    pub guide: String,
    /// Where it is kept, when it is.
    pub place: Option<Place>,
    /// New, or one that goes on.
    pub saved: Saved,
    /// For one that goes on: what the agent should know of the time between.
    pub back: String,
    /// What the student chose the last time, where the engine still offers it.
    pub picks: Vec<Pick>,
    pub tell: Tell,
}

pub struct Chat {
    pub id: String,
    engine: &'static Engine,
    access: ChatAccess,
    picks: Vec<Pick>,
    commands: mpsc::UnboundedSender<Command>,
    shared: Mutex<Shared>,
    tell: Tell,
    guide: String,
    /// Empty once the chat is somebody else's to write. One writer at a time.
    place: Mutex<Option<Place>>,
    /// Whether its task has nothing left to do.
    over: watch::Sender<bool>,
}

/// The engine's two streams, its folder, and what keeps it alive.
pub struct Ends {
    pub input: Box<dyn AsyncWrite + Send + Unpin>,
    pub output: Box<dyn AsyncRead + Send + Unpin>,
    pub folder: PathBuf,
    pub process: Option<Process>,
}

impl Chat {
    pub fn open(opening: Opening, ends: Ends) -> Arc<Self> {
        let (commands, heard) = mpsc::unbounded_channel();
        let Opening {
            engine,
            access,
            events,
            guide,
            picks,
            tell,
            place,
            saved,
            back,
        } = opening;
        let mut transcript = Transcript::new(engine.id, &access.alias, &access.token);
        let goes_on = !saved.lines.is_empty();
        transcript.restore(saved.lines);
        access.restore(saved.journals, transcript.next());
        let mut aside = saved.aside;
        if goes_on {
            aside.push(back);
        }
        let chat = Arc::new(Self {
            id: saved.id,
            engine,
            access,
            picks,
            commands,
            shared: Mutex::new(Shared {
                version: 1,
                state: State::Starting,
                error: None,
                sign_in: Vec::new(),
                options: Vec::new(),
                waiting: VecDeque::new(),
                transcript,
                turn: None,
                aside,
                // The engine still has it, unless it turns out not to.
                guide: (!goes_on).then(|| guide.clone()),
                touched: false,
                session: saved.session,
                updated_at: saved.updated_at,
                stale: false,
                unsaved: false,
            }),
            tell,
            guide,
            place: Mutex::new(place),
            over: watch::Sender::new(false),
        });
        tokio::spawn(live(chat.clone(), ends, heard, events));
        chat
    }

    fn shared(&self) -> MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn show(&self, shared: &Shared, lines: Vec<Line>) -> View {
        let waiting = shared.waiting.iter().filter_map(|message| match message {
            Message::Student(text, about) => Some(about.shown.as_ref().unwrap_or(text).clone()),
            Message::News(_) => None,
        });
        View {
            id: self.id.clone(),
            engine: self.engine.id,
            name: self.engine.name,
            version: shared.version,
            state: shared.state,
            error: shared.error.map(String::from),
            unsaved: shared.unsaved,
            sign_in: shared.sign_in.clone(),
            options: shared.options.clone(),
            waiting: waiting.collect(),
            lines,
        }
    }

    pub fn view(&self) -> View {
        let shared = self.shared();
        self.show(&shared, shared.transcript.lines())
    }

    fn dirty(&self) -> bool {
        let shared = self.shared();
        shared.touched || shared.transcript.has_changed()
    }

    fn flush(&self) {
        if !self.dirty() {
            return;
        }
        let view = {
            let mut shared = self.shared();
            shared.touched = false;
            shared.version += 1;
            shared.stale = true;
            let lines = shared.transcript.take_changed();
            if !lines.is_empty() {
                shared.updated_at = crate::commands::now();
            }
            self.show(&shared, lines)
        };
        (self.tell)(view);
    }

    // ---- Keeping it ----

    /// Write the chat down as it is now. One in which nothing was said leaves
    /// nothing behind.
    pub fn save(&self) {
        let place = self.place.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(place) = place.as_ref() else {
            // Nowhere to write it, which is no reason to go on trying.
            self.shared().stale = false;
            return;
        };
        let saved = {
            let mut shared = self.shared();
            shared.stale = false;
            if shared.transcript.is_empty() {
                return;
            }
            let lines = shared.transcript.lines();
            // What came of a late card is news the agent has not heard yet.
            let news = shared.waiting.iter().filter_map(|message| match message {
                Message::News(news) => Some(news.clone()),
                Message::Student(..) => None,
            });
            let aside = shared.aside.iter().cloned().chain(news).collect();
            Saved {
                title: history::title(&lines),
                updated_at: shared.updated_at.clone(),
                session: shared.session.clone(),
                working: shared.turn.is_some(),
                aside,
                journals: self.access.journals(),
                lines,
                ..Saved::new(&self.id, self.engine.id, &self.access.alias)
            }
        };
        let unsaved = place.write(&saved).is_err();
        let mut shared = self.shared();
        if shared.unsaved != unsaved {
            shared.unsaved = unsaved;
            shared.touched = true;
        }
    }

    /// End it, and wait until what is on disk is all there will be. From then
    /// on the file is free for whoever goes on with the chat or deletes it.
    pub async fn leave(self: &Arc<Self>) {
        self.close();
        let mut over = self.over.subscribe();
        let _ = tokio::time::timeout(LEAVE, over.wait_for(|over| *over)).await;
        let chat = self.clone();
        let _ = tokio::task::spawn_blocking(move || {
            chat.save();
            let mut place = chat.place.lock().unwrap_or_else(PoisonError::into_inner);
            let place = place.take();
            if chat.shared().transcript.is_empty() {
                let _ = place.map(|place| place.delete());
            }
        })
        .await;
    }

    fn become_(&self, state: State, error: Option<&'static str>) {
        let mut shared = self.shared();
        shared.state = state;
        shared.error = error;
        shared.touched = true;
    }

    // ---- What the student does ----

    pub fn send(&self, text: String, about: About) -> Result<(), &'static str> {
        {
            let mut shared = self.shared();
            if shared.state == State::Ended {
                return Err("ACP_ENDED");
            }
            if text.trim().is_empty() || text.len() > LONGEST_MESSAGE {
                return Err("ACP_MESSAGE");
            }
            if shared.waiting.len() >= MOST_WAITING {
                return Err("ACP_BUSY");
            }
            shared.waiting.push_back(Message::Student(text, about));
            shared.touched = true;
        }
        let _ = self.commands.send(Command::Look);
        Ok(())
    }

    /// End the turn and withdraw every open card. Answers with the messages
    /// that had not been sent, for the student to keep.
    pub fn stop(&self) -> Vec<String> {
        let mut unsent = Vec::new();
        {
            let mut shared = self.shared();
            for message in std::mem::take(&mut shared.waiting) {
                match message {
                    // A skill is picked again, not edited as text.
                    Message::Student(_, About { shown: Some(_), .. }) => {}
                    Message::Student(text, _) => unsent.push(text),
                    Message::News(news) => shared.aside.push(news),
                }
            }
            shared.touched = true;
        }
        let _ = self.commands.send(Command::Stop);
        unsent
    }

    /// `false` when that card is no longer open.
    pub fn answer(&self, card: &str, decision: Decision) -> bool {
        if card.starts_with("ask-") {
            let yes = decision != Decision::No;
            return self
                .commands
                .send(Command::Answer(card.into(), yes))
                .is_ok();
        }
        self.access.answer(card, decision)
    }

    pub fn read_only(&self, read_only: bool) {
        self.access.read_only(read_only);
    }

    pub fn sign_in(&self, method: String) {
        let _ = self.commands.send(Command::SignIn(method));
    }

    /// Work with another model, or think more or less, from the next message.
    pub fn choose(&self, pick: Pick) -> Result<(), &'static str> {
        match self.shared().state {
            State::Ready => {}
            State::Ended => return Err("ACP_ENDED"),
            _ => return Err("ACP_BUSY"),
        }
        let _ = self.commands.send(Command::Choose(pick));
        Ok(())
    }

    pub fn close(&self) {
        let _ = self.commands.send(Command::Close);
        self.access.close();
    }

    /// What a turn changed, for its undo. Not while the agent is at work, nor
    /// while a card of that turn is open.
    pub fn journal(&self, run_id: &str) -> Result<RunJournal, &'static str> {
        if self.shared().turn.is_some() {
            return Err("ACP_BUSY");
        }
        self.access.journal(run_id).ok_or("ACP_BUSY")
    }

    /// The student undid a turn. The agent hears of it with their next words.
    pub fn undone(&self, run_id: &str, restored: Restored, kept: Vec<Kept>) {
        self.access.forget(run_id);
        {
            let mut shared = self.shared();
            shared.aside.push(context::undone(&kept));
            shared.transcript.add(
                None,
                Body::Undone {
                    undone: run_id.into(),
                    restored: Some(restored),
                    kept,
                },
            );
        }
        self.flush();
        self.save();
    }

    // ---- What the task does ----

    /// The next message, if it is time for one: everything the agent has to be
    /// told before it, and the student's words last.
    fn next_turn(&self) -> Option<(String, Vec<String>, Option<(String, About)>)> {
        let mut shared = self.shared();
        if shared.state != State::Ready || shared.waiting.is_empty() {
            return None;
        }
        let run_id = format!("chat_{:032x}", rand::random::<u128>());
        let mut before: Vec<String> = shared.guide.take().into_iter().collect();
        before.append(&mut shared.aside);
        while let Some(Message::News(_)) = shared.waiting.front() {
            if let Some(Message::News(news)) = shared.waiting.pop_front() {
                before.push(news);
            }
        }
        let words = match shared.waiting.pop_front() {
            Some(Message::Student(text, about)) => Some((text, about)),
            _ => None,
        };
        let line = match &words {
            Some((text, about)) => Body::Student {
                text: about.shown.as_ref().unwrap_or(text).clone(),
            },
            None => Body::Notice {
                notice: Notice::Told,
                detail: String::new(),
            },
        };
        shared.transcript.add(Some(&run_id), line);
        shared.turn = Some(run_id.clone());
        shared.state = State::Working;
        shared.error = None;
        shared.touched = true;
        drop(shared);
        if let Some(scope) = words.as_ref().and_then(|(_, about)| about.scope.clone()) {
            self.access.set_scope(scope);
        }
        self.access.begin_turn(&run_id);
        Some((run_id, before, words))
    }

    fn end_turn(&self, notice: Option<(Notice, String)>) {
        let mut shared = self.shared();
        let turn = shared.turn.take();
        shared.transcript.settle();
        if let Some((notice, detail)) = notice {
            shared.transcript.notice(turn.as_deref(), notice, &detail);
        }
        if shared.state == State::Working {
            shared.state = State::Ready;
        }
        shared.touched = true;
        drop(shared);
        self.access.end_turn();
    }

    /// An event of NotaBene's own cards.
    fn event(&self, event: Event, cards: &mut HashMap<String, (u64, String)>) {
        let mut shared = self.shared();
        let transcript = &mut shared.transcript;
        match event {
            Event::Asked(card) | Event::Allowed(card) if cards.contains_key(&card.id) => {}
            Event::Asked(card) => {
                self.card(transcript, cards, card, Answer::Open);
            }
            Event::Allowed(card) => {
                self.card(transcript, cards, card, Answer::Allowed);
            }
            Event::Late(id) => {
                if let Some((line, _)) = cards.get(&id) {
                    transcript.answer(*line, Answer::Late);
                }
            }
            Event::Read { tool, note } => {
                let turn = shared.turn.clone();
                shared
                    .transcript
                    .add(turn.as_deref(), Body::Read { tool, note });
            }
            Event::Settled { id, late, outcome } => {
                let Some((line, what)) = cards.remove(&id) else {
                    return;
                };
                let code = outcome.as_ref().err().map(|error| {
                    let code = error["code"].as_str().unwrap_or("internal_error");
                    code.to_owned()
                });
                let now = match code.as_deref() {
                    None => Answer::Done,
                    Some("STUDENT_REFUSED") => Answer::Refused,
                    Some("STOPPED" | "CHAT_CLOSED") => Answer::Withdrawn,
                    Some(_) => Answer::Failed,
                };
                transcript.edit(line, |body| {
                    if let Body::Change { answer, error, .. } = body {
                        *answer = now;
                        *error = code.filter(|_| now == Answer::Failed);
                    }
                });
                if late {
                    let news = news(&what, now, &outcome);
                    // A stop is not a reason to start the agent again.
                    if now == Answer::Withdrawn || shared.state == State::Ended {
                        shared.aside.push(news);
                    } else {
                        shared.waiting.push_back(Message::News(news));
                    }
                }
            }
        }
    }

    fn card(
        &self,
        transcript: &mut Transcript,
        cards: &mut HashMap<String, (u64, String)>,
        card: super::permission::Card,
        answer: Answer,
    ) {
        let titles: Vec<&str> = card
            .change
            .notes
            .iter()
            .chain(&card.change.task)
            .map(|named| named.title.as_str())
            .take(5)
            .collect();
        let what = format!("{} {}", card.tool, serde_json::json!(titles));
        let (id, run_id) = (card.id.clone(), card.run_id.clone());
        let body = Body::Change {
            card,
            answer,
            error: None,
        };
        cards.insert(id, (transcript.add(Some(&run_id), body), what));
    }
}

fn news(what: &str, answer: Answer, outcome: &Outcome) -> String {
    let result = match outcome {
        Ok(value) | Err(value) => value.to_string(),
    };
    let result: String = result.chars().take(LONGEST_NEWS).collect();
    let said = match answer {
        Answer::Done => format!("allowed it, and it is done. The tool answered: {result}"),
        Answer::Refused => "said no, and nothing was changed.".into(),
        Answer::Withdrawn => "stopped, and nothing was changed.".into(),
        _ => format!("allowed it, but it could not be done: {result}"),
    };
    format!("(From NotaBene, about the change you were told to stop waiting for, {what}: the student {said})")
}

// ---- The engine ----

enum Heard {
    Update(Value),
    Asked(
        Box<RequestPermissionRequest>,
        Responder<RequestPermissionResponse>,
    ),
}

/// The answer to one of the engine's own requests.
struct Ask {
    line: u64,
    responder: Responder<RequestPermissionResponse>,
    options: Vec<PermissionOption>,
    until: Instant,
}

enum Work {
    Started(Result<Started, &'static str>),
    /// The engine's options after one was changed.
    Chosen(Result<Value, &'static str>),
    Ended(Result<StopReason, agent_client_protocol::Error>),
}

/// How the engine is asked for its session.
struct Session {
    folder: PathBuf,
    server: McpServer,
    /// The one to go on with.
    earlier: Option<String>,
}

struct Started {
    /// The session is a new one, whatever was said before.
    forgot: bool,
    sign_in: Vec<SignIn>,
    /// `None` when the student has to sign in first.
    session: Option<SessionId>,
    options: Vec<Setting>,
}

/// The whole life of a chat, from the handshake to the last change.
async fn live(
    chat: Arc<Chat>,
    ends: Ends,
    mut commands: mpsc::UnboundedReceiver<Command>,
    mut events: mpsc::UnboundedReceiver<Event>,
) {
    let (said, mut heard) = mpsc::channel(256);
    let said_too = said.clone();
    let mut cards = HashMap::new();
    let Ends {
        input,
        output,
        folder,
        process,
    } = ends;
    let talk = {
        let (chat, commands) = (&chat, &mut commands);
        let (heard, events, cards) = (&mut heard, &mut events, &mut cards);
        Client
            .v1()
            .name("notabene")
            .on_receive_notification(
                async move |update: SessionNotification, _| {
                    let update = serde_json::to_value(update.update).unwrap_or_default();
                    // Waiting here is what slows down an engine that floods.
                    let _ = said.send(Heard::Update(update)).await;
                    Ok(())
                },
                agent_client_protocol::on_receive_notification!(),
            )
            .on_receive_request(
                async move |request: RequestPermissionRequest, responder, _| {
                    let _ = said_too
                        .send(Heard::Asked(Box::new(request), responder))
                        .await;
                    Ok(())
                },
                agent_client_protocol::on_receive_request!(),
            )
            .connect_with(
                transport(input, output),
                async move |agent: ConnectionTo<Agent>| {
                    Ok(drive(chat, agent, folder, commands, heard, events, cards).await)
                },
            )
            .await
    };
    let error = talk.unwrap_or(Some("ACP_CRASHED"));
    // Nothing of the engine runs past this point.
    drop(process);
    chat.access.close();
    chat.end_turn(None);
    chat.become_(State::Ended, error);
    // A change already allowed is still made, and still shown.
    loop {
        while let Ok(event) = events.try_recv() {
            chat.event(event, &mut cards);
        }
        chat.flush();
        if chat.access.idle() && events.is_empty() {
            let saving = chat.clone();
            let _ = tokio::task::spawn_blocking(move || saving.save()).await;
            chat.flush();
            chat.over.send_replace(true);
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Why it ended, as a code, or `None` when the student closed it.
async fn drive(
    chat: &Arc<Chat>,
    agent: ConnectionTo<Agent>,
    folder: PathBuf,
    commands: &mut mpsc::UnboundedReceiver<Command>,
    heard: &mut mpsc::Receiver<Heard>,
    events: &mut mpsc::UnboundedReceiver<Event>,
    cards: &mut HashMap<String, (u64, String)>,
) -> Option<&'static str> {
    let server = McpServer::Http(
        McpServerHttp::new(chat.access.alias.clone(), chat.access.url.clone()).headers(vec![
            HttpHeader::new("Authorization", format!("Bearer {}", chat.access.token)),
        ]),
    );
    let open = |method: Option<String>| -> BoxFuture<'static, Work> {
        let limit = if method.is_some() { SIGN_IN } else { START };
        let session = Session {
            folder: folder.clone(),
            server: server.clone(),
            earlier: chat.shared().session.clone(),
        };
        let picks = chat.picks.clone();
        let work = start(agent.clone(), chat.engine.ask_mode, session, method, picks);
        Box::pin(async move {
            let started = tokio::time::timeout(limit, work).await;
            Work::Started(started.unwrap_or(Err("ACP_TIMEOUT")))
        })
    };
    let mut session: Option<SessionId> = None;
    let mut work: Option<BoxFuture<'static, Work>> = Some(open(None));
    let mut signing_in = false;
    let mut picks: VecDeque<Pick> = VecDeque::new();
    let mut asks: HashMap<String, Ask> = HashMap::new();
    let mut asked = chat.shared().transcript.next();
    // The student said no to the engine's own tool in this turn.
    let mut refused = false;
    let mut save_at: Option<Instant> = None;
    let stopping = Arc::new(AtomicBool::new(false));
    let mut patience: Option<Instant> = None;
    let mut tick = tokio::time::interval(PACE);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let closed = agent.incoming_closed();
    tokio::pin!(closed);

    loop {
        if let (None, Some(id)) = (&work, &session) {
            // Before the next message, which is meant for the new model.
            while let Some(pick) = picks.pop_front() {
                let wanted = options::wanted(&chat.shared().options, &pick);
                if let Some(option) = wanted {
                    let (agent, id) = (agent.clone(), id.clone());
                    work = Some(Box::pin(async move {
                        let set = choose(&agent, id, option, pick.value);
                        let set = tokio::time::timeout(CHOOSE, set).await;
                        Work::Chosen(set.unwrap_or(Err("ACP_OPTION")))
                    }));
                    break;
                }
            }
        }
        if let (None, Some(id)) = (&work, &session) {
            if let Some((_, before, words)) = chat.next_turn() {
                stopping.store(false, Ordering::Relaxed);
                refused = false;
                let turn = turn(
                    chat.clone(),
                    agent.clone(),
                    id.clone(),
                    stopping.clone(),
                    before,
                    words,
                );
                work = Some(Box::pin(async move { Work::Ended(turn.await) }));
            }
        }
        if save_at.is_none() && chat.shared().stale {
            let working = chat.shared().turn.is_some();
            save_at = Some(Instant::now() + if working { SAVE } else { Duration::ZERO });
        }
        let next_ask = asks.values().map(|ask| ask.until).min();
        let wake = [patience, next_ask, save_at].into_iter().flatten().min();
        tokio::select! {
            biased;
            command = commands.recv() => match command {
                None | Some(Command::Close) => return None,
                Some(Command::Look) => {}
                Some(Command::Stop) => {
                    chat.access.stop();
                    for (_, ask) in asks.drain() {
                        reply(chat, ask, None);
                    }
                    let working = chat.shared().turn.is_some();
                    if let (true, None, Some(id)) = (working, patience, &session) {
                        stopping.store(true, Ordering::Relaxed);
                        let _ = agent.send_notification(CancelNotification::new(id.clone()));
                        patience = Some(Instant::now() + GRACE);
                    }
                }
                Some(Command::Answer(id, yes)) => {
                    if let Some(ask) = asks.remove(&id) {
                        refused |= !yes;
                        reply(chat, ask, Some(yes));
                    }
                }
                Some(Command::Choose(pick)) => picks.push_back(pick),
                Some(Command::SignIn(method)) => {
                    let known = chat.shared().sign_in.iter().any(|way| way.id == method);
                    if work.is_none() && session.is_none() && known {
                        signing_in = true;
                        chat.become_(State::Starting, None);
                        work = Some(open(Some(method)));
                    }
                }
            },
            // Only while there is something to show: an idle chat wakes nothing.
            _ = tick.tick(), if chat.dirty() => chat.flush(),
            () = tokio::time::sleep_until(wake.unwrap_or_else(Instant::now)), if wake.is_some() => {
                let now = Instant::now();
                if patience.is_some_and(|until| until <= now) {
                    return Some("ACP_UNRESPONSIVE");
                }
                if save_at.is_some_and(|at| at <= now) {
                    save_at = None;
                    // Asked for once: what comes after this asks again.
                    chat.shared().stale = false;
                    let chat = chat.clone();
                    tokio::task::spawn_blocking(move || chat.save());
                }
                let late: Vec<String> = asks
                    .iter()
                    .filter(|(_, ask)| ask.until <= now)
                    .map(|(id, _)| id.clone())
                    .collect();
                for ask in late.iter().filter_map(|id| asks.remove(id)).collect::<Vec<_>>() {
                    reply(chat, ask, None);
                }
            }
            Some(said) = heard.recv() => match said {
                Heard::Update(update) => {
                    if session.is_some() && leaves(&update, chat.engine.ask_mode) {
                        return Some("ACP_CANNOT_ASK");
                    }
                    let mut shared = chat.shared();
                    if update["sessionUpdate"] == "config_option_update" {
                        shared.options = options::read(&update["configOptions"]);
                        shared.touched = true;
                    }
                    if let Some(turn) = shared.turn.clone() {
                        shared.transcript.update(&turn, &update);
                    }
                }
                Heard::Asked(request, responder) => {
                    let raw = serde_json::to_value(&*request).unwrap_or_default();
                    let options = request.options;
                    let mut shared = chat.shared();
                    let turn = shared.turn.clone().filter(|_| patience.is_none());
                    let answer = match turn {
                        None => RequestPermissionOutcome::Cancelled,
                        // A question with several answers, which a yes would
                        // answer with the first. Antigravity asks that way.
                        Some(_) if several(&options) => pick(&options, false),
                        Some(_) if asks.len() >= MOST_ASKS => RequestPermissionOutcome::Cancelled,
                        // NotaBene's own cards decide on those.
                        Some(_) if shared.transcript.asks_for_ours(&raw) => pick(&options, true),
                        Some(turn) => {
                            asked += 1;
                            let id = format!("ask-{asked}");
                            let line = shared.transcript.ask(&turn, &id, &raw);
                            let until = Instant::now() + ASK;
                            asks.insert(id, Ask { line, responder, options, until });
                            continue;
                        }
                    };
                    let _ = responder.respond(RequestPermissionResponse::new(answer));
                }
            },
            Some(event) = events.recv() => chat.event(event, cards),
            done = async { work.as_mut().expect("there is work").await }, if work.is_some() => {
                work = None;
                match done {
                    Work::Started(Ok(started)) => {
                        let mut shared = chat.shared();
                        if !started.sign_in.is_empty() {
                            shared.sign_in = started.sign_in;
                        }
                        shared.state = if started.session.is_some() {
                            State::Ready
                        } else {
                            State::SignedOut
                        };
                        shared.options = started.options;
                        shared.touched = true;
                        if let Some(id) = &started.session {
                            shared.session = Some(id.to_string());
                        }
                        if started.forgot && !shared.transcript.is_empty() {
                            let said = shared.transcript.recalled(LONGEST_RECALL);
                            shared.guide = Some(format!("{}\n\n{}", chat.guide, context::recall(&said)));
                            shared.transcript.notice(None, Notice::Forgotten, "");
                        }
                        session = started.session;
                        signing_in = false;
                    }
                    Work::Started(Err(_)) if agent.is_incoming_closed() => {
                        return Some("ACP_CRASHED");
                    }
                    // They may have closed the browser, and can try again.
                    Work::Started(Err(error)) if signing_in && error != "ACP_CANNOT_ASK" => {
                        signing_in = false;
                        chat.become_(State::SignedOut, Some("ACP_SIGN_IN"));
                    }
                    Work::Started(Err(error)) => return Some(error),
                    Work::Chosen(result) => {
                        if agent.is_incoming_closed() {
                            return Some("ACP_CRASHED");
                        }
                        let mut shared = chat.shared();
                        shared.touched = true;
                        match result {
                            Ok(now) if mode_option(&now).is_some_and(|mode| mode["currentValue"] != chat.engine.ask_mode) => {
                                return Some("ACP_CANNOT_ASK");
                            }
                            Ok(now) => {
                                shared.options = options::read(&now);
                                shared.error = None;
                            }
                            Err(error) => shared.error = Some(error),
                        }
                    }
                    Work::Ended(result) => {
                        patience = None;
                        for (_, ask) in asks.drain() {
                            reply(chat, ask, None);
                        }
                        if agent.is_incoming_closed() {
                            return Some("ACP_CRASHED");
                        }
                        let signed_out = matches!(&result, Err(error) if i32::from(error.code) == SIGNED_OUT);
                        chat.end_turn(match result {
                            Ok(StopReason::EndTurn) => None,
                            // Codex takes a no as the end of its turn.
                            Ok(StopReason::Cancelled) if refused && !stopping.load(Ordering::Relaxed) => {
                                Some((Notice::Refused, String::new()))
                            }
                            Ok(StopReason::Cancelled) => Some((Notice::Stopped, String::new())),
                            Ok(StopReason::Refusal) => Some((Notice::Declined, String::new())),
                            Ok(_) => Some((Notice::Limit, String::new())),
                            Err(error) => Some((Notice::Failed, error.message)),
                        });
                        if signed_out {
                            session = None;
                            // It may not have heard what came with the message.
                            chat.shared().guide = Some(chat.guide.clone());
                            chat.become_(State::SignedOut, None);
                        }
                    }
                }
            }
            () = &mut closed => return Some("ACP_CRASHED"),
        }
    }
}

fn pick(options: &[PermissionOption], yes: bool) -> RequestPermissionOutcome {
    // Never for more than this one time.
    let kind = if yes {
        PermissionOptionKind::AllowOnce
    } else {
        PermissionOptionKind::RejectOnce
    };
    let option = options.iter().find(|option| option.kind == kind);
    option.map_or(RequestPermissionOutcome::Cancelled, |option| {
        RequestPermissionOutcome::Selected(SelectedPermissionOutcome::new(option.option_id.clone()))
    })
}

fn several(options: &[PermissionOption]) -> bool {
    let yes = |option: &&PermissionOption| option.kind == PermissionOptionKind::AllowOnce;
    options.iter().filter(yes).count() > 1
}

/// `None` when nobody answered.
fn reply(chat: &Chat, ask: Ask, yes: Option<bool>) {
    let answer = yes.map_or(RequestPermissionOutcome::Cancelled, |yes| {
        pick(&ask.options, yes)
    });
    let allowed = matches!(answer, RequestPermissionOutcome::Selected(_)) && yes == Some(true);
    let _ = ask
        .responder
        .respond(RequestPermissionResponse::new(answer));
    let now = match yes {
        Some(true) if allowed => Answer::Allowed,
        // The engine offers no way to say yes just once.
        Some(true) => Answer::Failed,
        Some(false) => Answer::Refused,
        None => Answer::Withdrawn,
    };
    chat.shared().transcript.answer(ask.line, now);
}

/// Whether the engine has left the mode in which it asks.
fn leaves(update: &Value, mode: &str) -> bool {
    match update["sessionUpdate"].as_str() {
        Some("current_mode_update") => update["currentModeId"] != mode,
        Some("config_option_update") => mode_option(&update["configOptions"])
            .is_some_and(|option| option["currentValue"] != mode),
        _ => false,
    }
}

fn mode_option(options: &Value) -> Option<&Value> {
    let options = options.as_array()?;
    options.iter().find(|option| option["category"] == "mode")
}

/// Answers with all the engine's options as they now are: another model can
/// offer other levels.
async fn choose(
    agent: &ConnectionTo<Agent>,
    session: SessionId,
    option: String,
    value: String,
) -> Result<Value, &'static str> {
    let set = SetSessionConfigOptionRequest::new(session, option, value.as_str());
    let now = agent.send_request(set).block_task().await;
    let now = now.map_err(|_| "ACP_OPTION")?;
    let now = serde_json::to_value(&now).map_err(|_| "ACP_OPTION")?;
    Ok(now["configOptions"].clone())
}

/// The handshake, or after signing in only the session, left in the mode in
/// which the engine asks.
async fn start(
    agent: ConnectionTo<Agent>,
    mode: &'static str,
    session: Session,
    method: Option<String>,
    picks: Vec<Pick>,
) -> Result<Started, &'static str> {
    let crashed = |_| "ACP_CRASHED";
    let mut sign_in = Vec::new();
    if let Some(method) = method {
        let signed_in = agent.send_request(AuthenticateRequest::new(method));
        signed_in.block_task().await.map_err(crashed)?;
    } else {
        // No files and no terminal: the engine has its own.
        let hello = agent
            .send_request(InitializeRequest::new(ProtocolVersion::V1))
            .block_task()
            .await
            .map_err(crashed)?;
        if hello.protocol_version != ProtocolVersion::V1 {
            return Err("ACP_UNSUPPORTED_VERSION");
        }
        if !hello.agent_capabilities.mcp_capabilities.http {
            return Err("ACP_NO_HTTP_MCP");
        }
        for way in &hello.auth_methods {
            // One that wants a key, a terminal or a project in Google Cloud
            // (Antigravity's `agent-platform`) is not for this panel.
            if let AuthMethod::Agent(way) = way {
                let id = way.id.to_string().to_lowercase();
                if !id.contains("key") && id != "agent-platform" {
                    sign_in.push(SignIn {
                        id: way.id.to_string(),
                        name: way.name.clone(),
                    });
                }
            }
        }
    }
    let signed_out = |sign_in| Started {
        forgot: false,
        sign_in,
        session: None,
        options: Vec::new(),
    };
    let Session {
        folder,
        server,
        earlier,
    } = session;
    let mut found = None;
    if let Some(id) = &earlier {
        match again(&agent, id, &folder, &server).await {
            Ok(listed) => found = Some((SessionId::new(id.as_str()), listed)),
            Err(error) if i32::from(error.code) == SIGNED_OUT => return Ok(signed_out(sign_in)),
            Err(_) if agent.is_incoming_closed() => return Err("ACP_CRASHED"),
            // It no longer has it, or cannot go back to one.
            Err(_) => {}
        }
    }
    let forgot = found.is_none();
    let (id, listed) = if let Some(found) = found {
        found
    } else {
        let new = NewSessionRequest::new(folder).mcp_servers(vec![server]);
        match agent.send_request(new).block_task().await {
            Ok(opened) => {
                let listed = serde_json::to_value(&opened).unwrap_or_default();
                (opened.session_id, listed)
            }
            Err(error) if i32::from(error.code) == SIGNED_OUT => return Ok(signed_out(sign_in)),
            Err(error) => return Err(crashed(error)),
        }
    };
    if !can_ask(&listed, mode) {
        return Err("ACP_CANNOT_ASK");
    }
    let mut options = options::read(&listed["configOptions"]);
    for pick in picks {
        if let Some(option) = options::wanted(&options, &pick) {
            // What was liked once is not a reason to refuse a chat.
            if let Ok(now) = choose(&agent, id.clone(), option, pick.value).await {
                options = options::read(&now);
            }
        }
    }
    // The mode goes last, so that nothing chosen before can have undone it.
    let cannot = |_| "ACP_CANNOT_ASK";
    if let Some(option) = mode_option(&listed["configOptions"]) {
        let option = option["id"].as_str().unwrap_or("mode").to_owned();
        let set = SetSessionConfigOptionRequest::new(id.clone(), option, mode);
        let now = agent.send_request(set).block_task().await.map_err(cannot)?;
        let now = serde_json::to_value(&now).unwrap_or_default();
        if mode_option(&now["configOptions"]).is_none_or(|option| option["currentValue"] != mode) {
            return Err("ACP_CANNOT_ASK");
        }
    } else {
        let set = SetSessionModeRequest::new(id.clone(), mode);
        agent.send_request(set).block_task().await.map_err(cannot)?;
    }
    Ok(Started {
        forgot,
        sign_in,
        session: Some(id),
        options,
    })
}

/// Go on with a session the engine has kept. `resume` says nothing of what
/// was said before. `load` says it all again, before its answer and outside a
/// turn, where nothing is listened to. An engine without either answers with
/// an error, as one that has lost the session does.
async fn again(
    agent: &ConnectionTo<Agent>,
    id: &str,
    folder: &Path,
    server: &McpServer,
) -> Result<Value, agent_client_protocol::Error> {
    let resume = ResumeSessionRequest::new(id.to_owned(), folder).mcp_servers(vec![server.clone()]);
    match agent.send_request(resume).block_task().await {
        Ok(opened) => return Ok(serde_json::to_value(&opened).unwrap_or_default()),
        Err(error) if i32::from(error.code) == SIGNED_OUT => return Err(error),
        Err(_) => {}
    }
    let load = LoadSessionRequest::new(id.to_owned(), folder).mcp_servers(vec![server.clone()]);
    let opened = agent.send_request(load).block_task().await?;
    Ok(serde_json::to_value(&opened).unwrap_or_default())
}

async fn turn(
    chat: Arc<Chat>,
    agent: ConnectionTo<Agent>,
    session: SessionId,
    stopping: Arc<AtomicBool>,
    mut parts: Vec<String>,
    words: Option<(String, About)>,
) -> Result<StopReason, agent_client_protocol::Error> {
    if let Some((text, about)) = words {
        let open = match &about.note_id {
            Some(id) => chat.access.open_note(id).await,
            None => None,
        };
        let open = open
            .as_ref()
            .zip(about.note_id.as_ref())
            .map(|((title, at), id)| (id.as_str(), title.as_str(), at.as_str()));
        let scope = chat.access.described().await;
        parts.push(context::now(&scope, open, about.selection.as_deref()));
        if about.shown.is_some() {
            parts.push(context::SKILL.into());
        }
        parts.push(text);
    }
    // Stopped while the open note was being saved: nothing is sent.
    if stopping.load(Ordering::Relaxed) {
        return Ok(StopReason::Cancelled);
    }
    let parts = parts
        .into_iter()
        .map(|text| ContentBlock::Text(TextContent::new(text)))
        .collect();
    let answer = agent.send_request(PromptRequest::new(session, parts));
    Ok(answer.block_task().await?.stop_reason)
}

#[cfg(test)]
mod tests;
