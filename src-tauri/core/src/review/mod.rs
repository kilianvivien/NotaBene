//! Accepted lecture proposals and their inverse. No model or I/O here.
//! Both hosts validate the entire plan before committing any of it.
pub(crate) mod document;

use crate::{
    library::{Note, Task},
    note::{History, NoteEdit, NotePatch},
    task::TaskCommand,
    unicode::js_trim,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[cfg_attr(feature = "bindings", ts(rename = "ReviewLocator"))]
pub struct Locator {
    index: usize,
    text: String,
    #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
    anchor: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum ReviewItem {
    Missed {
        id: String,
        after: Option<Locator>,
        offset_ms: u64,
        text: String,
    },
    Stressed {
        id: String,
        offset_ms: u64,
        quote: String,
    },
    Task {
        id: String,
        task_id: String,
        title: String,
        due_at: Option<String>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct ReviewedNote {
    pub note_id: String,
    pub updated_at: String,
    #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
    pub before: Value,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct ReviewedTask {
    pub id: String,
    pub updated_at: String,
}

#[derive(Debug, Default, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct ReviewReceipt {
    pub notes: Vec<ReviewedNote>,
    pub tasks: Vec<ReviewedTask>,
    pub applied: Vec<String>,
    pub skipped: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum ReviewCommand {
    Apply {
        note_id: String,
        recording_id: String,
        transcript_id: String,
        transcript_recording_id: String,
        items: Vec<ReviewItem>,
        label: String,
        headings: Vec<String>,
        prefixes: Vec<String>,
    },
    Undo {
        notes: Vec<ReviewedNote>,
        tasks: Vec<ReviewedTask>,
    },
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum ReviewError {
    InvalidInput,
    NotFound,
    Conflict,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct ReviewPlan {
    pub receipt: ReviewReceipt,
    pub notes: Vec<Note>,
    pub create: Vec<Task>,
    pub link_to: Option<String>,
    pub trash: Vec<String>,
}

impl ReviewPlan {
    fn write(&mut self, note: Note, doc: Value, now: &str, undo: bool) -> Result<(), ReviewError> {
        let edit = NoteEdit {
            note_id: note.id.clone(),
            base_updated_at: note.updated_at.clone(),
            patch: NotePatch {
                doc: Some(doc),
                ..Default::default()
            },
            history: if undo {
                History::User {
                    cause: Some("restore".into()),
                }
            } else {
                History::Ai { cause: None }
            },
            run_id: None,
        };
        let before = note.doc.clone();
        let updated = edit
            .plan(note, now)
            .map_err(|_| ReviewError::InvalidInput)?
            .ok_or(ReviewError::Conflict)?
            .note;
        if !undo {
            self.receipt.notes.push(ReviewedNote {
                note_id: updated.id.clone(),
                updated_at: updated.updated_at.clone(),
                before,
            });
        }
        self.notes.push(updated);
        Ok(())
    }
}

impl ReviewCommand {
    pub fn note_ids(&self) -> Vec<&str> {
        match self {
            Self::Undo { notes, .. } => notes.iter().map(|n| n.note_id.as_str()).collect(),
            Self::Apply {
                note_id,
                transcript_id,
                items,
                ..
            } => {
                let mut ids = vec![note_id.as_str()];
                if note_id != transcript_id
                    && items
                        .iter()
                        .any(|i| matches!(i, ReviewItem::Stressed { .. }))
                {
                    ids.push(transcript_id);
                }
                ids
            }
        }
    }

    pub fn task_ids(&self) -> Vec<&str> {
        match self {
            Self::Undo { tasks, .. } => tasks.iter().map(|t| t.id.as_str()).collect(),
            Self::Apply { items, .. } => items
                .iter()
                .filter_map(|item| match item {
                    ReviewItem::Task { task_id, .. } => Some(task_id.as_str()),
                    _ => None,
                })
                .collect(),
        }
    }

    pub fn plan(
        self,
        notes: Vec<Note>,
        tasks: Vec<Task>,
        now: &str,
    ) -> Result<ReviewPlan, ReviewError> {
        use ReviewError::*;
        let mut current: HashMap<_, _> = notes
            .into_iter()
            .filter(|n| n.trashed_at.is_none())
            .map(|n| (n.id.clone(), n))
            .collect();
        let mut plan = ReviewPlan::default();
        let task_ids = self.task_ids();
        if task_ids.iter().collect::<HashSet<_>>().len() != task_ids.len() {
            return Err(InvalidInput);
        }
        match self {
            Self::Undo { notes, tasks: refs } => {
                for entry in notes {
                    let note = current.remove(&entry.note_id).ok_or(NotFound)?;
                    if note.updated_at != entry.updated_at {
                        return Err(Conflict);
                    }
                    plan.write(note, entry.before, now, true)?;
                }
                for entry in refs {
                    if tasks.iter().any(|t| {
                        t.id == entry.id
                            && t.updated_at == entry.updated_at
                            && t.trashed_at.is_none()
                    }) {
                        plan.trash.push(entry.id);
                    }
                }
            }
            Self::Apply {
                note_id,
                recording_id,
                transcript_id,
                transcript_recording_id,
                items,
                label,
                headings,
                prefixes,
            } => {
                if items.is_empty() || recording_id.is_empty() {
                    return Err(InvalidInput);
                }
                let lecture = current.remove(&note_id).ok_or(NotFound)?;
                let separate = transcript_id != note_id
                    && items
                        .iter()
                        .any(|i| matches!(i, ReviewItem::Stressed { .. }));
                let transcript = if separate {
                    Some(current.remove(&transcript_id).ok_or(NotFound)?)
                } else {
                    None
                };
                let mut doc = lecture.doc.clone();
                let mut spoken = transcript.as_ref().map(|note| note.doc.clone());
                let marked = document::highlight(
                    spoken.as_mut().unwrap_or(&mut doc),
                    &items,
                    &transcript_recording_id,
                    &headings,
                    &prefixes,
                    &mut plan.receipt.skipped,
                );
                let placed = document::insert(
                    &mut doc,
                    &items,
                    &recording_id,
                    &headings,
                    &label,
                    &mut plan.receipt.skipped,
                );
                let course_id = lecture.course_id.clone();
                if !placed.is_empty() || (!separate && !marked.is_empty()) {
                    plan.write(lecture, doc, now, false)?;
                }
                if !marked.is_empty() {
                    if let (Some(note), Some(doc)) = (transcript, spoken) {
                        plan.write(note, doc, now, false)?;
                    }
                }
                plan.receipt.applied.extend(placed);
                plan.receipt.applied.extend(marked);
                for item in items {
                    let ReviewItem::Task {
                        id,
                        task_id,
                        title,
                        due_at,
                    } = item
                    else {
                        continue;
                    };
                    if let Some(date) = &due_at {
                        chrono::DateTime::parse_from_rfc3339(date).map_err(|_| InvalidInput)?;
                    }
                    let task = Task {
                        id: task_id,
                        title: js_trim(&title).into(),
                        course_id: course_id.clone(),
                        due_at,
                        status: "todo".into(),
                        priority: "none".into(),
                        created_at: now.into(),
                        updated_at: now.into(),
                        details: String::new(),
                        tag_ids: vec![],
                        order: 0,
                        parent_id: None,
                        remind_at: None,
                        reminded_at: None,
                        recurrence: None,
                        completed_at: None,
                        last_completed_at: None,
                        trashed_at: None,
                        import_key: None,
                    };
                    let prior = tasks.iter().find(|t| t.id == task.id).cloned();
                    let command = TaskCommand::Create {
                        task,
                        note_ids: vec![note_id.clone()],
                    };
                    let created = command
                        .plan(prior, None, vec![], now)
                        .map_err(|_| InvalidInput)?
                        .task;
                    plan.link_to = Some(note_id.clone());
                    plan.receipt.tasks.push(ReviewedTask {
                        id: created.id.clone(),
                        updated_at: created.updated_at.clone(),
                    });
                    plan.receipt.applied.push(id);
                    plan.create.push(created);
                }
            }
        }
        Ok(plan)
    }
}
