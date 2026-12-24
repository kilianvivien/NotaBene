//! One local worker. Source generations, rather than a stream of document
//! bodies, survive a quit, a helper failure or a burst of saves.
mod query;
mod worker;
use crate::db::Store;
use notabene_store::db::semantic::{self, Embedding};
use query::Queries;
pub use query::SearchBox;
use std::sync::{mpsc, OnceLock};
use std::time::{Duration, Instant};
use worker::Indexer;

static MODEL: OnceLock<String> = OnceLock::new();

#[derive(serde::Deserialize)]
struct Batch {
    model: String,
    vectors: Vec<Option<Embedding>>,
}

/// The vector for one search or question. `ticket` is what lets a query that
/// was typed over be dropped before it reaches the model.
pub(crate) fn typed_vector(
    query: &crate::db::model::NoteQuery,
    ticket: &query::Ticket,
) -> Option<(&'static str, Embedding)> {
    let model = MODEL.get()?;
    let vector =
        Queries::shared().vector(semantic::query_text(query)?, ticket, |helper, text| {
            // The warm helper can have been killed since the last search. One
            // fresh start, then the text results stand alone.
            let mut batch = helper.embed(&[text]).or_else(|_| helper.embed(&[text]))?;
            if batch.model != *model {
                return Err("sentence model changed".into());
            }
            Ok(batch.vectors.pop().flatten())
        })?;
    Some((model.as_str(), vector))
}

pub(crate) fn query_vector(
    query: &crate::db::model::NoteQuery,
) -> Option<(&'static str, Embedding)> {
    typed_vector(query, &ticket(None))
}

pub fn ticket(from: Option<SearchBox>) -> query::Ticket {
    Queries::shared().ticket(from)
}

/// Notes close in meaning, or `None` when there is no sentence model on this
/// Mac (or it has not started yet) — which the graph says, rather than
/// showing an empty answer as if there were nothing to find.
pub fn neighbours(store: &Store) -> Option<notabene_store::db::model::MeaningGraph> {
    semantic::neighbours(store, MODEL.get()?).ok()
}

/// Notes a search by meaning cannot find yet. `None` without a sentence model:
/// nothing is being read then, and nothing should say so.
pub fn unread(store: &Store) -> Option<u32> {
    MODEL.get()?;
    semantic::unread(store).ok()
}

pub fn cached(store: &Store, texts: &[String]) -> Option<Vec<f64>> {
    semantic::scores(store, MODEL.get()?, texts).ok().flatten()
}

fn drain(
    store: &Store,
    model: &str,
    wake: &mpsc::Receiver<()>,
    mut infer: impl FnMut(&[&str]) -> Result<Batch, String>,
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
            .flat_map(|source| source.passages.iter().map(|(_, text)| text.as_str()))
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

/// Longer than the editor's autosave ceiling (`AUTOSAVE_MAX_MS`, five seconds),
/// so someone typing without a pause never looks quiet.
const QUIET: Duration = Duration::from_secs(6);
/// A lecture is typed for an hour. Its notes are still read along the way.
const LONGEST_WAIT: Duration = Duration::from_secs(120);

/// Wait for the saves to stop before reading what they changed: every autosave
/// wakes this worker, and a sentence model should not start under a typing
/// hand. False when the library has closed.
fn settle(wake: &mpsc::Receiver<()>, quiet: Duration, longest: Duration) -> bool {
    let started = Instant::now();
    while started.elapsed() < longest {
        match wake.recv_timeout(quiet) {
            Ok(()) => (),
            Err(mpsc::RecvTimeoutError::Timeout) => return true,
            Err(mpsc::RecvTimeoutError::Disconnected) => return false,
        }
    }
    true
}

// Clone the store before installing its change listener so the worker
// doesn't keep its own sender alive. One queued wakeup covers any burst.
pub fn start(store: Store) -> mpsc::SyncSender<()> {
    let (wake, events) = mpsc::sync_channel(1);
    if !store.is_read_only() {
        let _ = std::thread::Builder::new()
            .name("semantic-index".into())
            .spawn(move || {
                std::thread::sleep(Duration::from_secs(2));
                let mut indexer = Indexer::default();
                let Ok(batch) = indexer.embed(&[]) else {
                    eprintln!("sentence helper unavailable; semantic indexing paused");
                    return;
                };
                if batch.model.is_empty() {
                    return;
                }
                let model = batch.model;
                if semantic::prepare(&store, &model).is_err() {
                    eprintln!("could not prepare semantic index");
                    return;
                }
                let _ = MODEL.set(model.clone());
                loop {
                    if drain(&store, &model, &events, |texts| indexer.embed(texts)).is_err() {
                        eprintln!("semantic indexing paused until next library change");
                    }
                    if store.is_read_only() {
                        break;
                    }
                    match events.recv_timeout(Duration::from_secs(30)) {
                        Ok(()) => (),
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            indexer = Indexer::default();
                            if events.recv().is_err() {
                                break;
                            }
                        }
                    }
                    if !settle(&events, QUIET, LONGEST_WAIT) {
                        break;
                    }
                }
            });
    }
    wake
}

#[test]
fn indexing_waits_for_the_typing_to_stop_but_not_for_ever() {
    let ms = Duration::from_millis;
    let (save, wake) = mpsc::sync_channel(1);
    let typing = std::thread::spawn(move || {
        for _ in 0..10 {
            let _ = save.try_send(());
            std::thread::sleep(ms(20));
        }
        save
    });
    let started = Instant::now();
    assert!(settle(&wake, ms(150), ms(5_000)));
    assert!(started.elapsed() >= ms(300));
    let save = typing.join().unwrap();

    // Saves that never stop.
    let typing = std::thread::spawn(move || {
        while save.send(()).is_ok() {
            std::thread::sleep(ms(5));
        }
    });
    assert!(settle(&wake, ms(1_000), ms(100)));
    drop(wake);
    typing.join().unwrap();

    let (save, wake) = mpsc::sync_channel::<()>(1);
    drop(save);
    assert!(!settle(&wake, ms(1_000), ms(1_000)));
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

#[cfg(test)]
pub(crate) fn index_fixture(store: &Store) -> (usize, usize) {
    index_with(store, &mut Indexer::default())
}

#[cfg(test)]
fn index_with(store: &Store, indexer: &mut Indexer) -> (usize, usize) {
    let model = indexer.embed(&[]).unwrap().model;
    assert!(!model.is_empty(), "local sentence model required");
    semantic::prepare(store, &model).unwrap();
    assert_eq!(MODEL.get_or_init(|| model.clone()), &model);
    refresh_fixture(store, indexer)
}

#[cfg(test)]
fn refresh_fixture(store: &Store, indexer: &mut Indexer) -> (usize, usize) {
    let (_sender, events) = mpsc::sync_channel(1);
    let mut total = 0;
    let mut indexed = 0;
    drain(store, MODEL.get().unwrap(), &events, |texts| {
        let batch = indexer.embed(texts)?;
        total += texts.len();
        indexed += batch.vectors.iter().flatten().count();
        Ok(batch)
    })
    .unwrap();
    (total, indexed)
}

#[cfg(test)]
pub(crate) fn benchmark_index(store: &Store) -> impl FnMut() -> (usize, usize) + '_ {
    let mut indexer = Indexer::default();
    let mut first = true;
    move || {
        if std::mem::take(&mut first) {
            index_with(store, &mut indexer)
        } else {
            refresh_fixture(store, &mut indexer)
        }
    }
}
