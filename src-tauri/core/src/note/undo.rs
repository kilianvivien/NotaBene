//! Session history is independent of the snapshot retention cadence.
//! A cursor is valid only for the durable revision we last acknowledged.
use super::{EditPlan, History, NoteEdit, NotePatch};
use crate::library::Note;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Arc};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct UndoRequest {
    pub note_id: String,
    pub base_updated_at: String,
    pub redo: bool,
    /// Whole-run undo may consume only that run's own entry.
    pub run_id: Option<String>,
    /// Supplied only when the run outlived its in-memory cursor.
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub fallback: Option<NotePatch>,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum UndoOutcome {
    Empty,
    Conflict,
    AlreadyUndone,
    NeedsSnapshots {
        note_ids: Vec<String>,
    },
    Applied {
        note: Note,
        run_id: Option<String>,
    },
    /// The student's undo reached an agent's change. Their ⌘Z undoes only
    /// their own edits (`docs/m3-coediting.md` §6): an agent's change is
    /// undone from its run or from versions, never silently by the
    /// keystroke that undid the student's last word.
    AgentChange,
}

#[derive(Clone)]
struct Entry {
    run: Option<String>,
    /// The pre-image of an agent's edit.
    agent: bool,
    // Store compact JSON instead of retaining a tree of allocations per save.
    target: Arc<str>,
}
impl Entry {
    fn new(note: &Note, run: Option<String>) -> Self {
        Self {
            run,
            agent: false,
            target: serde_json::to_string(note)
                .expect("serializable note")
                .into(),
        }
    }
}
#[derive(Clone, Default)]
struct Cursor {
    version: String,
    past: Vec<Entry>,
    future: Vec<Entry>,
    used: u64,
}

#[derive(Clone, Default)]
pub struct UndoHistory {
    cursors: HashMap<String, Cursor>,
    clock: u64,
}

impl UndoHistory {
    pub fn forget(&mut self, id: &str) {
        self.cursors.remove(id);
    }
    // Bound the session as well as each note. Evict whole inactive cursors
    // so the retained side of an undo/redo chain always remains contiguous.
    fn trim(&mut self) {
        while self.cursors.len() > 1
            && (self.cursors.len() > 100
                || self
                    .cursors
                    .values()
                    .flat_map(|c| c.past.iter().chain(&c.future))
                    .map(|e| e.target.len())
                    .sum::<usize>()
                    > 32 * 1024 * 1024)
        {
            let id = self
                .cursors
                .iter()
                .min_by_key(|(_, c)| c.used)
                .unwrap()
                .0
                .clone();
            self.cursors.remove(&id);
        }
    }

    pub fn record(&mut self, before: &Note, after: &Note, run: Option<&str>) {
        self.record_by(before, after, run, false);
    }

    /// `record`, marking an agent's edit so the student's undo stops there.
    pub fn record_by(&mut self, before: &Note, after: &Note, run: Option<&str>, agent: bool) {
        if before.id != after.id || before.updated_at == after.updated_at {
            return;
        }
        self.clock += 1;
        let c = self.cursors.entry(before.id.clone()).or_default();
        if c.version != before.updated_at {
            *c = Cursor::default();
        }
        c.used = self.clock;
        c.version = after.updated_at.clone();
        c.future.clear();
        // Keep the first pre-image of consecutive writes from a single run.
        if run.is_none() || c.past.last().and_then(|e| e.run.as_deref()) != run {
            let mut entry = Entry::new(before, run.map(str::to_owned));
            entry.agent = agent;
            c.past.push(entry);
        }
        self.limit(&before.id);
    }

    pub(super) fn checkpoint(&mut self, note: &Note) {
        if let Some(c) = self.cursors.get_mut(&note.id) {
            c.past.push(Entry::new(note, None));
            self.limit(&note.id);
        }
    }

    fn limit(&mut self, id: &str) {
        let c = self.cursors.get_mut(id).expect("recorded cursor");
        while c.past.len() > 1
            && (c.past.len() > 100
                || c.past.iter().map(|e| e.target.len()).sum::<usize>() > 16 * 1024 * 1024)
        {
            c.past.remove(0);
        }
        self.trim();
    }

    /// One stale member vetoes the entire group, including cursor movement.
    pub fn travel_batch(
        &mut self,
        requests: Vec<UndoRequest>,
        notes: Vec<Option<Note>>,
        now: &str,
    ) -> Result<Vec<UndoOutcome>, String> {
        if requests.len() != notes.len() {
            return Err("missing history input".into());
        }
        let missing: Vec<_> = requests
            .iter()
            .filter(|r| {
                r.run_id.is_some() && r.fallback.is_none() && !self.cursors.contains_key(&r.note_id)
            })
            .map(|r| r.note_id.clone())
            .collect();
        if !missing.is_empty() {
            return Ok(vec![UndoOutcome::NeedsSnapshots { note_ids: missing }]);
        }
        let mut next = self.clone();
        let mut results = Vec::new();
        for (request, note) in requests.into_iter().zip(notes) {
            let Some(note) = note else {
                return Ok(vec![UndoOutcome::Conflict]);
            };
            let result = next.travel(request, note, now)?;
            if matches!(result, UndoOutcome::Conflict) {
                return Ok(vec![UndoOutcome::Conflict]);
            }
            results.push(result);
        }
        next.trim();
        *self = next;
        Ok(results)
    }

    fn travel(
        &mut self,
        req: UndoRequest,
        current: Note,
        now: &str,
    ) -> Result<UndoOutcome, String> {
        use UndoOutcome::*;
        if current.id != req.note_id || current.updated_at != req.base_updated_at {
            return Ok(Conflict);
        }
        if !self.cursors.contains_key(&req.note_id) {
            if let (Some(run), Some(patch)) = (&req.run_id, req.fallback) {
                let edit = NoteEdit {
                    note_id: req.note_id.clone(),
                    base_updated_at: req.base_updated_at.clone(),
                    patch,
                    history: History::Editor { cause: None },
                    run_id: None,
                };
                let Some(prior) = edit.plan(current.clone(), now)? else {
                    return Ok(Conflict);
                };
                self.cursors.insert(
                    req.note_id.clone(),
                    Cursor {
                        version: current.updated_at.clone(),
                        past: vec![Entry::new(&prior.note, Some(run.clone()))],
                        ..Default::default()
                    },
                );
            }
        }
        let Some(c) = self.cursors.get_mut(&req.note_id) else {
            return Ok(Empty);
        };
        if c.version != current.updated_at {
            return Ok(Conflict);
        }
        if let Some(run) = &req.run_id {
            if req.redo {
                return Ok(Conflict);
            }
            if c.future.iter().any(|e| e.run.as_ref() == Some(run)) {
                return Ok(if c.past.iter().any(|e| e.run.as_ref() == Some(run)) {
                    Conflict
                } else {
                    AlreadyUndone
                });
            }
            if c.past.last().and_then(|e| e.run.as_ref()) != Some(run)
                || c.past
                    .iter()
                    .filter(|e| e.run.as_ref() == Some(run))
                    .count()
                    != 1
            {
                return Ok(Conflict);
            }
        }
        if req.run_id.is_none() && !req.redo && c.past.last().is_some_and(|e| e.agent) {
            return Ok(AgentChange);
        }
        let (source, dest) = if req.redo {
            (&mut c.future, &mut c.past)
        } else {
            (&mut c.past, &mut c.future)
        };
        let Some(entry) = source.last() else {
            return Ok(Empty);
        };
        let prior: Note = serde_json::from_value(
            crate::doc::parse_json(&entry.target).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let run_id = entry.run.clone();
        // A change the student redid is theirs to undo again, so the inverse
        // never carries the agent's mark.
        let inverse = Entry::new(&current, run_id.clone());
        // Order and Trash have independent lifecycles. Never move a note
        // between the library and Trash as a side effect of a content undo.
        let edit = NoteEdit {
            note_id: req.note_id,
            base_updated_at: req.base_updated_at,
            patch: NotePatch {
                title: Some(prior.title),
                doc: Some(prior.doc),
                course_id: Some(prior.course_id),
                section_id: Some(prior.section_id),
                tag_ids: Some(prior.tag_ids),
                pinned: Some(prior.pinned),
                archived: Some(prior.archived),
            },
            history: History::Editor {
                cause: Some("restore".into()),
            },
            run_id: None,
        };
        let Some(EditPlan { mut note, .. }) = edit.plan(current, now)? else {
            return Ok(Conflict);
        };
        note.import_key = prior.import_key;
        note.imported_at = prior.imported_at;
        source.pop();
        dest.push(inverse);
        c.version = note.updated_at.clone();
        self.clock += 1;
        c.used = self.clock;
        Ok(Applied { note, run_id })
    }
}
