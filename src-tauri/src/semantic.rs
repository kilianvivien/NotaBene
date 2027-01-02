//! Search by meaning: which model reads the notes, and the one thread that
//! does it. Source generations, rather than a stream of document bodies,
//! survive a quit, a helper failure or a burst of saves.
//!
//! Apple's contextual model is the default, and its older sentence models on a
//! Mac that does not have it yet. The student can choose
//! multilingual-e5-small, which runs here after a download, or Mistral Embed,
//! which does not run here. No model ever stands in for another: when the
//! chosen one cannot work, search finds words only and Settings says why.
mod download;
pub mod e5;
mod mistral;
mod worker;
use crate::db::Store;
use notabene_core::related;
use notabene_store::db::semantic::{self, Embedding, CONTEXTUAL, E5, MISTRAL};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, State};
use worker::Indexer;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SearchModel {
    #[default]
    Apple,
    E5,
    Mistral,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchModelStatus {
    active: SearchModel,
    /// Notes read, of those there are to read.
    read: u32,
    total: u32,
    /// Notes read without a result, which only their words can find.
    unusable: u32,
    /// Apple's older models are in use, because macOS lacks the newer one.
    older: bool,
    /// Why reading stopped, as a code the interface translates.
    problem: Option<String>,
    installed: bool,
    downloading: bool,
    downloaded: u64,
    download_size: u64,
    download_failure: Option<String>,
}

struct Control {
    active: SearchModel,
    /// What the index holds, once it is known to be this model's.
    model: Option<&'static str>,
    problem: Option<String>,
    /// The student asked for it now: do not wait for the typing to stop.
    now: bool,
    /// Apple's helper has to be started again, to see a model that arrived.
    reopen: bool,
    app: Option<AppHandle>,
    wake: Option<mpsc::SyncSender<()>>,
}

static CONTROL: Mutex<Control> = Mutex::new(Control {
    active: SearchModel::Apple,
    model: None,
    problem: None,
    now: false,
    reopen: false,
    app: None,
    wake: None,
});

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn active() -> SearchModel {
    lock(&CONTROL).active
}

fn wake() {
    if let Some(wake) = &lock(&CONTROL).wake {
        let _ = wake.try_send(());
    }
}

#[derive(Serialize, Deserialize)]
struct Batch {
    model: String,
    vectors: Vec<Option<Embedding>>,
}

/// A vector of length one, as every comparison expects.
fn unit(mut vector: Vec<f32>) -> Option<Vec<f32>> {
    let length = vector.iter().map(|x| x * x).sum::<f32>().sqrt();
    if !length.is_finite() || length <= 0. {
        return None;
    }
    vector.iter_mut().for_each(|x| *x /= length);
    Some(vector)
}

// -- Apple's models ----------------------------------------------------------

/// A text to read, with what the rest of its note is written in.
#[derive(Clone, Copy, Serialize)]
struct Passage<'a> {
    text: &'a str,
    language: Option<&'a str>,
}

impl<'a> Passage<'a> {
    fn of(text: &'a str) -> Self {
        Self {
            text,
            language: None,
        }
    }
}

const fn apple_indexer() -> Indexer {
    Indexer::new(
        || {
            let mut command = Command::new(crate::asr::apple::helper_path()?);
            command
                .arg("embedding-worker")
                .arg(notabene_core::related::small_words());
            Ok(command)
        },
        // Opening the model takes about a second, more on a busy Mac.
        Duration::from_secs(10),
    )
}

/// Questions have a process of their own, so that a search never waits for a
/// transcript to be read. It stays open while the student searches.
static ANSWERS: Mutex<Indexer> = Mutex::new(apple_indexer());
static ANSWERED: Mutex<Option<Instant>> = Mutex::new(None);

fn ask_apple(texts: &[Passage]) -> Result<Batch, String> {
    let mut answers = lock(&ANSWERS);
    let was_open = answers.is_open();
    let result = answers.embed(texts);
    *lock(&ANSWERED) = Some(Instant::now());
    if !was_open && answers.is_open() {
        // The index has a thread that closes what is idle, but not in a
        // library opened read-only, which can be searched all the same.
        std::thread::spawn(|| loop {
            std::thread::sleep(IDLE);
            let mut answers = lock(&ANSWERS);
            if lock(&ANSWERED).is_none_or(|last| last.elapsed() >= IDLE) {
                answers.release();
                break;
            }
        });
    }
    result
}

// -- multilingual-e5-small ---------------------------------------------------

/// The model is too large to open twice, so questions and passages share one
/// process. Passages go a few at a time and let a question pass first.
#[cfg(not(test))]
static LOCAL: Mutex<Indexer> = Mutex::new(Indexer::new(
    || {
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut command = Command::new(program);
        command.arg(e5::FLAG).arg(model_folder()?);
        Ok(command)
    },
    Duration::from_secs(60),
));
static QUESTIONS: AtomicUsize = AtomicUsize::new(0);
const LOCAL_BATCH: usize = 4;

fn model_folder() -> Result<std::path::PathBuf, String> {
    let app = lock(&CONTROL).app.clone().ok_or("stopped")?;
    Ok(download::folder(&crate::settings::data_dir(&app)?))
}

#[cfg(not(test))]
fn run_local(texts: &[&str]) -> Result<Vec<Option<Embedding>>, String> {
    Ok(lock(&LOCAL).embed(texts)?.vectors)
}

/// Tests have no app to start as a second process.
#[cfg(test)]
fn run_local(texts: &[&str]) -> Result<Vec<Option<Embedding>>, String> {
    static READER: std::sync::OnceLock<e5::Reader> = std::sync::OnceLock::new();
    let open = || {
        let dir = std::env::var("NB_E5_DIR").expect("NB_E5_DIR, the folder of the model");
        e5::Reader::open(std::path::Path::new(&dir)).unwrap()
    };
    READER.get_or_init(open).embed(texts)
}

fn local_passages(texts: &[&str]) -> Result<Vec<Option<Embedding>>, String> {
    let mut vectors = Vec::new();
    for few in texts.chunks(LOCAL_BATCH) {
        while QUESTIONS.load(Ordering::Acquire) > 0 {
            std::thread::sleep(Duration::from_millis(20));
        }
        let few: Vec<_> = few.iter().map(|text| format!("passage: {text}")).collect();
        let few: Vec<_> = few.iter().map(String::as_str).collect();
        vectors.extend(run_local(&few)?);
    }
    Ok(vectors)
}

fn local_question(text: &str) -> Option<Embedding> {
    QUESTIONS.fetch_add(1, Ordering::AcqRel);
    let result = run_local(&[&format!("query: {text}")]);
    QUESTIONS.fetch_sub(1, Ordering::AcqRel);
    // The thread closes the model when it has been idle, and only it does.
    wake();
    result.ok()?.pop()?
}

// -- Questions ---------------------------------------------------------------

/// A search box asks the same thing again on every refresh. With a hosted
/// model each time would be another request.
static ASKED: Mutex<VecDeque<(&'static str, String, Embedding)>> = Mutex::new(VecDeque::new());
const ASKED_KEPT: usize = 32;

/// What the search field holds now. A question it no longer asks is dropped
/// before it reaches the model.
static TYPED: Mutex<String> = Mutex::new(String::new());
/// One question at a time. Those that wait here are the ones worth dropping.
static TURN: Mutex<()> = Mutex::new(());

fn known(model: &'static str, text: &str) -> Option<Embedding> {
    let asked = lock(&ASKED);
    let found = asked
        .iter()
        .find(|(of, asked, _)| *of == model && asked == text);
    found.map(|(_, _, vector)| vector.clone())
}

/// The vector of a question that waits for its answer: Ask, or an agent.
pub(crate) fn query_vector(
    query: &crate::db::model::NoteQuery,
) -> Option<(&'static str, Embedding)> {
    question_vector(query, false)
}

/// The same for a field that is being typed in, where only the latest counts.
pub(crate) fn typed_vector(
    query: &crate::db::model::NoteQuery,
) -> Option<(&'static str, Embedding)> {
    question_vector(query, true)
}

fn question_vector(
    query: &crate::db::model::NoteQuery,
    typed: bool,
) -> Option<(&'static str, Embedding)> {
    let (engine, model, app) = {
        let control = lock(&CONTROL);
        (control.active, control.model?, control.app.clone())
    };
    let text = semantic::query_text(query)?;
    if typed {
        text.clone_into(&mut lock(&TYPED));
    }
    if let Some(vector) = known(model, text) {
        return Some((model, vector));
    }
    // A hosted model can answer Ask while the field waits for its own answer.
    let _turn = (typed || engine != SearchModel::Mistral).then(|| lock(&TURN));
    if typed && *lock(&TYPED) != text {
        return None;
    }
    // The list and the suggestions ask the same thing at once.
    if let Some(vector) = known(model, text) {
        return Some((model, vector));
    }
    let vector = match engine {
        SearchModel::Apple => {
            let mut batch = ask_apple(&[Passage {
                text,
                language: related::language(text),
            }])
            .ok()?;
            if batch.model != *model {
                return None;
            }
            batch.vectors.pop()??
        }
        SearchModel::E5 => local_question(text)?,
        SearchModel::Mistral => {
            let answer = mistral_key(app.as_ref()).and_then(|key| mistral::question(&key, text));
            // Settings is where a search that found only words explains itself.
            let mut control = lock(&CONTROL);
            if control.active == engine {
                control.problem = answer.as_ref().err().map(|code| (*code).to_owned());
            }
            drop(control);
            let mut vector = answer.ok()??;
            if let Some(language) = related::language(text) {
                language.clone_into(&mut vector.language);
            }
            vector
        }
    };
    let mut asked = lock(&ASKED);
    asked.push_front((model, text.to_owned(), vector.clone()));
    asked.truncate(ASKED_KEPT);
    Some((model, vector))
}

/// Mistral does not say what a text is written in. Its scores depend on it,
/// so search compares a question with the notes of its own language first.
fn name_languages(passages: &[Passage], vectors: &mut [Option<Embedding>]) {
    for (passage, vector) in passages.iter().zip(vectors) {
        if let Some(vector) = vector {
            let language = related::language(passage.text).or(passage.language);
            language.unwrap_or("en").clone_into(&mut vector.language);
        }
    }
}

fn mistral_key(app: Option<&AppHandle>) -> Result<String, &'static str> {
    #[cfg(test)]
    if app.is_none() {
        return std::env::var("MISTRAL_API_KEY").map_err(|_| "no_key");
    }
    mistral::key(app.ok_or("stopped")?)
}

/// Notes close in meaning, or `None` when no model has read the notes: the
/// chosen one cannot work, or it has not started yet. The graph says so,
/// rather than showing an empty answer as if there were nothing to find.
pub fn neighbours(store: &Store) -> Option<notabene_store::db::model::MeaningGraph> {
    let model = lock(&CONTROL).model?;
    semantic::neighbours(store, model).ok()
}

/// Notes close in meaning to this one, by what the index holds already.
pub fn close_to(store: &Store, note_id: &str) -> Vec<related::Related> {
    let Some(model) = lock(&CONTROL).model else {
        return vec![];
    };
    semantic::close_to(store, model, note_id).unwrap_or_default()
}

/// How close the excerpts after the first are to it. Those the index does not
/// know are read now, but only by Apple's model and only when it is the chosen
/// one: no score at all leaves the list as its words ranked it.
pub fn similarity(store: &Store, texts: &[String]) -> Vec<f64> {
    let (engine, model) = {
        let control = lock(&CONTROL);
        (control.active, control.model)
    };
    let known = model.and_then(|model| semantic::scores(store, model, texts).ok().flatten());
    if known.is_some() || engine != SearchModel::Apple {
        return known.unwrap_or_default();
    }
    let passages: Vec<_> = texts.iter().map(|text| Passage::of(text)).collect();
    let Ok(batch) = ask_apple(&passages) else {
        return vec![];
    };
    let Some(vectors) = batch.vectors.into_iter().collect::<Option<Vec<_>>>() else {
        return vec![];
    };
    let Some((first, others)) = vectors.split_first() else {
        return vec![];
    };
    if others.iter().any(|other| other.language != first.language) {
        return vec![];
    }
    let dot = |other: &Embedding| {
        let pairs = first.vector.iter().zip(&other.vector);
        pairs.map(|(a, b)| f64::from(*a) * f64::from(*b)).sum()
    };
    others.iter().map(dot).collect()
}

// -- The index ---------------------------------------------------------------

fn drain(
    store: &Store,
    model: &str,
    wake: &mpsc::Receiver<()>,
    mut infer: impl FnMut(&[Passage]) -> Result<Batch, String>,
) -> Result<(), String> {
    loop {
        if store.is_read_only() || matches!(wake.try_recv(), Err(mpsc::TryRecvError::Disconnected))
        {
            return Ok(());
        }
        let sources = semantic::pending(store).map_err(|e| e.to_string())?;
        if sources.is_empty() {
            return Ok(());
        }
        let texts: Vec<_> = sources
            .iter()
            .flat_map(|source| {
                source.passages.iter().map(|(_, text)| Passage {
                    text,
                    language: source.language,
                })
            })
            .collect();
        let mut vectors = Vec::new();
        for chunk in texts.chunks(32) {
            if store.is_read_only() {
                return Ok(());
            }
            let batch = infer(chunk)?;
            if batch.model != model {
                return Err("sentence model changed".into());
            }
            vectors.extend(batch.vectors);
        }
        semantic::publish(store, model, &sources, &vectors).map_err(|e| e.to_string())?;
    }
}

/// A name that lasts as long as the process. There are only ever a few.
fn lasting(name: String) -> &'static str {
    static NAMES: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());
    let mut names = lock(&NAMES);
    if let Some(known) = names.iter().find(|known| **known == name) {
        return known;
    }
    let name: &'static str = Box::leak(name.into_boxed_str());
    names.push(name);
    name
}

/// Read everything this model has not read yet.
fn read_all(
    store: &Store,
    engine: SearchModel,
    events: &mpsc::Receiver<()>,
    apple: &mut Indexer,
) -> Result<(), String> {
    let mut key = String::new();
    let model = match engine {
        SearchModel::Apple => {
            let model = apple.embed::<Passage>(&[])?.model;
            if model.is_empty() {
                return Err("apple_unavailable".into());
            }
            lasting(model)
        }
        SearchModel::E5 => {
            if !download::installed(&model_folder()?) {
                return Err("not_downloaded".into());
            }
            E5
        }
        SearchModel::Mistral => {
            let app = lock(&CONTROL).app.clone();
            key = mistral_key(app.as_ref())?;
            MISTRAL
        }
    };
    if lock(&CONTROL).model != Some(model) {
        semantic::prepare(store, model).map_err(|e| e.to_string())?;
        let mut control = lock(&CONTROL);
        if control.active != engine {
            return Ok(());
        }
        control.model = Some(model);
    }
    drain(store, model, events, |passages| {
        if active() != engine {
            return Err("changed".into());
        }
        let texts: Vec<_> = passages.iter().map(|passage| passage.text).collect();
        let vectors = match engine {
            SearchModel::Apple => return apple.embed(passages),
            SearchModel::E5 => local_passages(&texts)?,
            SearchModel::Mistral => {
                let mut vectors = mistral::passages(&key, &texts)?;
                name_languages(passages, &mut vectors);
                vectors
            }
        };
        Ok(Batch {
            model: model.into(),
            vectors,
        })
    })
}

const IDLE: Duration = Duration::from_secs(30);
/// Autosave stores a note at least every five seconds while it is written, so
/// a longer silence is a pause. Nothing is read for the index before one: the
/// processor belongs to the typing. A hosted model waits longer, so that it is
/// not sent each version. Neither waits for ever.
const PAUSE: Duration = Duration::from_secs(6);
const LONGEST_WAIT: Duration = Duration::from_secs(300);
/// A network or a busy server may come back by itself. A missing key or a
/// refused one does not, and is not tried again until something changes.
const TRY_AGAIN: Duration = Duration::from_secs(300);

/// Wait until there may be something to read. `false` when the store is gone.
fn wait(events: &mpsc::Receiver<()>, engine: SearchModel, apple: &mut Indexer) -> bool {
    let started = Instant::now();
    let passing = matches!(lock(&CONTROL).problem.as_deref(), Some("offline" | "busy"));
    match events.recv_timeout(IDLE) {
        Ok(()) => (),
        Err(mpsc::RecvTimeoutError::Disconnected) => return false,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            apple.release();
            #[cfg(not(test))]
            lock(&LOCAL).release();
            if passing {
                let left = TRY_AGAIN.saturating_sub(started.elapsed());
                match events.recv_timeout(left) {
                    Ok(()) => (),
                    Err(mpsc::RecvTimeoutError::Timeout) => return true,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return false,
                }
            } else if events.recv().is_err() {
                return false;
            }
        }
    }
    let changed = Instant::now();
    let pause = if engine == SearchModel::Mistral {
        IDLE
    } else {
        PAUSE
    };
    while !std::mem::take(&mut lock(&CONTROL).now) && changed.elapsed() < LONGEST_WAIT {
        match events.recv_timeout(pause) {
            Ok(()) => (),
            Err(mpsc::RecvTimeoutError::Timeout) => break,
            Err(mpsc::RecvTimeoutError::Disconnected) => return false,
        }
    }
    true
}

// Clone the store before installing its change listener so the worker
// doesn't keep its own sender alive. One queued wakeup covers any burst.
pub fn start(app: &AppHandle, store: Store) -> mpsc::SyncSender<()> {
    let (wake, events) = mpsc::sync_channel(1);
    {
        let mut control = lock(&CONTROL);
        control.active = crate::settings::search_model(app);
        control.app = Some(app.clone());
    }
    if !store.is_read_only() {
        lock(&CONTROL).wake = Some(wake.clone());
        let _ = std::thread::Builder::new()
            .name("semantic-index".into())
            .spawn(move || {
                std::thread::sleep(Duration::from_secs(2));
                let mut apple = apple_indexer();
                loop {
                    let engine = {
                        let mut control = lock(&CONTROL);
                        control.now = false;
                        if std::mem::take(&mut control.reopen) {
                            apple.release();
                        }
                        control.active
                    };
                    let result = read_all(&store, engine, &events, &mut apple);
                    {
                        let mut control = lock(&CONTROL);
                        if control.active != engine {
                            continue;
                        }
                        control.problem = result.err();
                        if let Some(problem) = &control.problem {
                            eprintln!("search by meaning paused: {problem}");
                        }
                    }
                    if store.is_read_only() || !wait(&events, engine, &mut apple) {
                        break;
                    }
                }
            });
    }
    wake
}

// -- Commands ----------------------------------------------------------------

/// Use this model from now on. Choosing the one in use tries it again.
#[tauri::command]
pub fn search_model_choose(model: SearchModel) {
    {
        let mut control = lock(&CONTROL);
        if control.active != model {
            control.active = model;
            control.model = None;
        }
        control.problem = None;
        control.now = true;
    }
    wake();
}

#[tauri::command]
pub fn search_model_status(
    app: AppHandle,
    store: State<'_, Store>,
) -> Result<SearchModelStatus, String> {
    let (active, model, mut problem) = {
        let control = lock(&CONTROL);
        (control.active, control.model, control.problem.clone())
    };
    if store.is_read_only() {
        problem = Some("read_only".into());
    }
    let (read, total) = semantic::progress(&store, model).map_err(|e| e.to_string())?;
    let (downloading, downloaded, failure) = download::progress();
    let folder = download::folder(&crate::settings::data_dir(&app)?);
    Ok(SearchModelStatus {
        active,
        read,
        total,
        unusable: semantic::unusable(&store, model).map_err(|e| e.to_string())?,
        older: active == SearchModel::Apple
            && model.is_some_and(|model| !model.starts_with(CONTEXTUAL)),
        problem,
        installed: download::installed(&folder),
        downloading,
        downloaded,
        download_size: download::SIZE,
        download_failure: failure.map(str::to_owned),
    })
}

/// Ask macOS for its newer model, then read the notes again with it.
#[tauri::command]
pub async fn search_model_get_apple() -> Result<(), String> {
    let run = || crate::asr::apple::run(&["embedding-assets".into()], None);
    let answer = tauri::async_runtime::spawn_blocking(run).await;
    let answer = answer.map_err(|e| e.to_string())??;
    if answer["available"] != true {
        return Err("unavailable".into());
    }
    // An open helper keeps the older models until it is started again.
    lock(&ANSWERS).release();
    let mut control = lock(&CONTROL);
    control.reopen = true;
    if control.active == SearchModel::Apple {
        control.model = None;
        control.problem = None;
        control.now = true;
    }
    drop(control);
    wake();
    Ok(())
}

#[tauri::command]
pub async fn search_model_download(app: AppHandle) -> Result<(), String> {
    download::install(&download::folder(&crate::settings::data_dir(&app)?)).await
}

#[tauri::command]
pub fn search_model_cancel_download() {
    download::cancel();
}

#[tauri::command]
pub fn search_model_remove(app: AppHandle) -> Result<(), String> {
    if active() == SearchModel::E5 {
        return Err("in_use".into());
    }
    #[cfg(not(test))]
    lock(&LOCAL).release();
    download::remove(&download::folder(&crate::settings::data_dir(&app)?))
}

#[test]
fn indexing_resumes_after_failure_and_reuses_persisted_scores() {
    use crate::db::notes;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("semantic.sqlite");
    let store = Store::open(&path, Default::default()).unwrap();
    let now = "2026-12-18T00:00:00Z";
    let rows: Vec<_> = (0..35)
        .map(|i| {
            let input: notabene_core::note::NewNote = serde_json::from_value(serde_json::json!({
                "id":format!("n{i}"),"title":format!("Lecture {i}"),"updatedAt":now
            }))
            .unwrap();
            input.build(now).unwrap()
        })
        .collect();
    notes::upsert_many(&store, &rows).unwrap();
    let (_sender, wake) = mpsc::sync_channel(1);
    assert!(drain(&store, "model", &wake, |_| Err("helper failed".into())).is_err());
    let mut sizes = Vec::new();
    drain(&store, "model", &wake, |texts| {
        // A save can acquire the store while the helper is working.
        store.ping().unwrap();
        sizes.push(texts.len());
        Ok(Batch {
            model: "model".into(),
            vectors: texts
                .iter()
                .map(|_| {
                    Some(Embedding {
                        language: "en".into(),
                        vector: vec![0., 1.],
                    })
                })
                .collect(),
        })
    })
    .unwrap();
    assert_eq!(sizes, [32, 3]);
    drop(store);
    let reopened = Store::open(&path, Default::default()).unwrap();
    semantic::prepare(&reopened, "model").unwrap();
    assert!(semantic::pending(&reopened).unwrap().is_empty());
    let texts = rows
        .iter()
        .take(2)
        .map(|note| notabene_core::related::excerpt(&note.title, &note.doc))
        .collect::<Vec<_>>();
    assert_eq!(
        semantic::scores(&reopened, "model", &texts).unwrap(),
        Some(vec![1.])
    );
}

/// The model a measurement runs with: `NB_SEARCH_MODEL=e5` (and `NB_E5_DIR`)
/// or `mistral` (and `MISTRAL_API_KEY`, which costs money). Apple's otherwise.
#[cfg(test)]
fn measured() -> SearchModel {
    match std::env::var("NB_SEARCH_MODEL").as_deref() {
        Ok("e5") => SearchModel::E5,
        Ok("mistral") => SearchModel::Mistral,
        _ => SearchModel::Apple,
    }
}

#[cfg(test)]
fn read_fixture(indexer: &mut Indexer, passages: &[Passage]) -> Result<Batch, String> {
    let texts: Vec<_> = passages.iter().map(|passage| passage.text).collect();
    let (model, vectors) = match measured() {
        SearchModel::Apple => return indexer.embed(passages),
        SearchModel::E5 => (E5, local_passages(&texts)?),
        SearchModel::Mistral if texts.is_empty() => (MISTRAL, vec![]),
        SearchModel::Mistral => {
            let mut vectors = mistral::passages(&mistral_key(None)?, &texts)?;
            name_languages(passages, &mut vectors);
            (MISTRAL, vectors)
        }
    };
    Ok(Batch {
        model: model.into(),
        vectors,
    })
}

#[cfg(test)]
pub(crate) fn embed_fixture(texts: &[&str]) -> Vec<Option<Embedding>> {
    let passages: Vec<_> = texts.iter().map(|text| Passage::of(text)).collect();
    read_fixture(&mut apple_indexer(), &passages)
        .unwrap()
        .vectors
}

#[cfg(test)]
pub(crate) fn index_fixture(store: &Store) -> (usize, usize) {
    index_with(store, &mut apple_indexer())
}

#[cfg(test)]
fn index_with(store: &Store, indexer: &mut Indexer) -> (usize, usize) {
    let model = read_fixture(indexer, &[]).unwrap().model;
    assert!(!model.is_empty(), "local sentence model required");
    semantic::prepare(store, &model).unwrap();
    let mut control = lock(&CONTROL);
    control.active = measured();
    control.model = Some(lasting(model));
    drop(control);
    refresh_fixture(store, indexer)
}

#[cfg(test)]
fn refresh_fixture(store: &Store, indexer: &mut Indexer) -> (usize, usize) {
    let (_sender, events) = mpsc::sync_channel(1);
    let mut total = 0;
    let mut indexed = 0;
    let model = lock(&CONTROL).model.unwrap();
    drain(store, model, &events, |texts| {
        let batch = read_fixture(indexer, texts)?;
        total += texts.len();
        indexed += batch.vectors.iter().flatten().count();
        Ok(batch)
    })
    .unwrap();
    (total, indexed)
}

#[cfg(test)]
pub(crate) fn benchmark_index(store: &Store) -> impl FnMut() -> (usize, usize) + '_ {
    let mut indexer = apple_indexer();
    let mut first = true;
    move || {
        if std::mem::take(&mut first) {
            index_with(store, &mut indexer)
        } else {
            refresh_fixture(store, &mut indexer)
        }
    }
}
