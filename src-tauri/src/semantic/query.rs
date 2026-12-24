//! Vectors for what the student searches and asks. One warm helper of its own,
//! so a search never queues behind the index, released after a quiet spell.
use super::worker::Indexer;
use notabene_store::db::semantic::Embedding;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long the sentence models stay loaded once nobody is searching.
const IDLE: Duration = Duration::from_secs(30);
/// Backspacing over a word and typing it again, or opening a second page of
/// the same search, should not embed anything twice.
const REMEMBERED: usize = 64;

/// Where a query is being typed. Each box has its own latest query: a letter
/// typed in the palette must not cancel the search behind it.
#[derive(Clone, Copy, serde::Deserialize, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum SearchBox {
    List,
    Palette,
}

/// One query's place in its box. Taken when the request arrives, not when a
/// thread gets to it.
pub struct Ticket(Option<(SearchBox, u64)>);

#[derive(Default)]
struct Session {
    helper: Indexer,
    recent: VecDeque<(String, Option<Embedding>)>,
    used: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Queries {
    session: Mutex<Session>,
    latest: [AtomicU64; 2],
}

impl Queries {
    pub(super) fn shared() -> &'static Self {
        static SHARED: OnceLock<Queries> = OnceLock::new();
        SHARED.get_or_init(Self::default)
    }

    pub(super) fn ticket(&self, from: Option<SearchBox>) -> Ticket {
        Ticket(from.map(|from| {
            (
                from,
                self.latest[from as usize].fetch_add(1, Ordering::Relaxed) + 1,
            )
        }))
    }

    /// A question or an agent's search has no box and is never stale.
    fn stale(&self, ticket: &Ticket) -> bool {
        ticket
            .0
            .is_some_and(|(from, n)| self.latest[from as usize].load(Ordering::Relaxed) != n)
    }

    /// `None` also when something newer was typed while this waited its turn,
    /// so a fast typist pays for the last query and not for every letter.
    pub(super) fn vector(
        &self,
        text: &str,
        ticket: &Ticket,
        embed: impl FnOnce(&mut Indexer, &str) -> Result<Option<Embedding>, String>,
    ) -> Option<Embedding> {
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        if self.stale(ticket) {
            return None;
        }
        if let Some(at) = session.recent.iter().position(|(known, _)| known == text) {
            let hit = session.recent.remove(at)?;
            let vector = hit.1.clone();
            session.recent.push_front(hit);
            return vector;
        }
        let vector = embed(&mut session.helper, text).ok()?;
        session.recent.push_front((text.into(), vector.clone()));
        session.recent.truncate(REMEMBERED);
        let sleeping = session.used.replace(Instant::now()).is_none();
        drop(session);
        if sleeping {
            Self::shared().release_when_idle();
        }
        if self.stale(ticket) {
            return None;
        }
        vector
    }

    fn release_when_idle(&'static self) {
        let _ = std::thread::Builder::new()
            .name("query-embeddings".into())
            .spawn(move || {
                let mut wait = IDLE;
                loop {
                    std::thread::sleep(wait);
                    match self.release(Instant::now()) {
                        Some(left) => wait = left,
                        None => return,
                    }
                }
            });
    }

    /// Let the helper go, or say how long it still has.
    fn release(&self, now: Instant) -> Option<Duration> {
        let mut session = self.session.lock().unwrap_or_else(|e| e.into_inner());
        let quiet = now.saturating_duration_since(session.used?);
        if quiet < IDLE {
            return Some(IDLE - quiet);
        }
        session.helper = Indexer::default();
        session.used = None;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn embedding(x: f32) -> Option<Embedding> {
        Some(Embedding {
            language: "en".into(),
            vector: vec![x],
        })
    }

    #[test]
    fn a_query_overtaken_in_its_own_box_never_reaches_the_model() {
        let queries = Queries::default();
        let old = queries.ticket(Some(SearchBox::List));
        let palette = queries.ticket(Some(SearchBox::Palette));
        let question = queries.ticket(None);
        let new = queries.ticket(Some(SearchBox::List));
        assert!(queries
            .vector("ener", &old, |_, _| panic!("stale query embedded"))
            .is_none());
        for (text, ticket) in [("energy", &new), ("force", &palette), ("why", &question)] {
            assert!(queries
                .vector(text, ticket, |_, _| Ok(embedding(1.)))
                .is_some());
        }
    }

    #[test]
    fn a_query_overtaken_while_the_model_worked_answers_nothing() {
        let queries = Queries::default();
        let old = queries.ticket(Some(SearchBox::List));
        let vector = queries.vector("ener", &old, |_, _| {
            queries.ticket(Some(SearchBox::List));
            Ok(embedding(1.))
        });
        assert!(vector.is_none());
    }

    #[test]
    fn repeats_are_remembered_failures_are_not() {
        let queries = Queries::default();
        let calls = Cell::new(0);
        let ask = |text: &str, result: Result<Option<Embedding>, String>| {
            queries.vector(text, &queries.ticket(None), |_, _| {
                calls.set(calls.get() + 1);
                result
            })
        };
        assert!(ask("energy", Err("helper stopped".into())).is_none());
        assert!(ask("energy", Ok(embedding(1.))).is_some());
        assert!(ask("energy", Ok(None)).is_some());
        // A language with no model is an answer too.
        assert!(ask("energía", Ok(None)).is_none());
        assert!(ask("energía", Ok(embedding(2.))).is_none());
        assert_eq!(calls.get(), 3);
        for i in 0..REMEMBERED {
            ask(&i.to_string(), Ok(embedding(0.)));
        }
        ask("energy", Ok(embedding(1.)));
        assert_eq!(calls.get(), 3 + REMEMBERED + 1);
    }

    #[test]
    fn the_helper_goes_after_a_quiet_spell_and_not_before() {
        let queries = Queries::default();
        let start = Instant::now();
        queries.session.lock().unwrap().used = Some(start);
        let half = IDLE / 2;
        assert_eq!(queries.release(start + half), Some(IDLE - half));
        assert_eq!(queries.release(start + IDLE), None);
        assert!(queries.session.lock().unwrap().used.is_none());
    }
}
