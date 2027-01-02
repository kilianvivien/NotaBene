//! A note edit is based on one durable revision. The host commits the plan
//! together with its pre-edit snapshot, links, search index and journal removal.
pub mod batch;
pub mod blocks;
pub mod recovery;
pub mod derived;
pub mod steps;
pub mod undo;
use crate::{doc::NoteDoc, doc_text::flatten_doc, library::Note, present};
use chrono::{DateTime, SecondsFormat};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS), ts(optional_fields))]
pub struct NotePatch {
    pub title: Option<String>,
    #[cfg_attr(feature = "bindings", ts(type = "unknown", optional))]
    pub doc: Option<serde_json::Value>,
    #[serde(default, deserialize_with = "present")]
    pub course_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub section_id: Option<Option<String>>,
    pub tag_ids: Option<Vec<String>>,
    pub pinned: Option<bool>,
    pub archived: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "source",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum History {
    Editor { cause: Option<String> },
    User { cause: Option<String> },
    Ai { cause: Option<String> },
    Agent { cause: Option<String> },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct NoteEdit {
    pub note_id: String,
    pub base_updated_at: String,
    pub patch: NotePatch,
    pub history: History,
    pub run_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditPlan {
    pub note: Note,
    pub cause: Option<String>,
    pub run_id: Option<String>,
    /// An agent wrote it: the student's undo stops at it.
    #[serde(skip)]
    pub agent: bool,
}

impl NoteEdit {
    pub fn plan(self, mut note: Note, now: &str) -> Result<Option<EditPlan>, String> {
        if note.id != self.note_id || note.updated_at != self.base_updated_at {
            return Ok(None);
        }
        let patch = self.patch;
        let content = patch.title.is_some() || patch.doc.is_some();
        let editor = matches!(self.history, History::Editor { .. });
        let agent = matches!(self.history, History::Agent { .. });
        let cause = match self.history {
            History::Editor { cause } => cause,
            History::Agent { cause } => Some(cause.unwrap_or_else(|| "agent".into())),
            History::User { cause } if content => Some(cause.unwrap_or_else(|| "session".into())),
            History::Ai { cause } if content => Some(cause.unwrap_or_else(|| "ai".into())),
            _ => None,
        };
        if !matches!(
            cause.as_deref(),
            None | Some("session" | "auto" | "agent" | "ai" | "restore" | "import")
        ) {
            return Err("invalid snapshot cause".into());
        }
        if let Some(title) = patch.title {
            if !editor && title.encode_utf16().count() > 500 {
                return Err("invalid note title".into());
            }
            note.title = title;
        }
        if let Some(doc) = patch.doc {
            let parsed = NoteDoc::from_value(doc.clone()).map_err(|e| e.to_string())?;
            note.plain_text = flatten_doc(&parsed);
            note.doc = doc;
        }
        if let Some(id) = patch.course_id {
            note.course_id = id;
        }
        if let Some(id) = patch.section_id {
            note.section_id = id;
        }
        if let Some(tags) = patch.tag_ids {
            note.tag_ids = tags;
        }
        if let Some(pinned) = patch.pinned {
            note.pinned = pinned;
        }
        if let Some(archived) = patch.archived {
            note.archived = archived;
        }

        note.updated_at = next_revision(&note.updated_at, now)?;
        Ok(Some(EditPlan {
            note,
            cause,
            run_id: self.run_id,
            agent,
        }))
    }
}

fn next_revision(base: &str, now: &str) -> Result<String, String> {
    // Two commands in one millisecond must never share a concurrency token.
    let parse = |s: &str| DateTime::parse_from_rfc3339(s).map_err(|e| e.to_string());
    let next = parse(base)?
        .checked_add_signed(chrono::Duration::milliseconds(1))
        .ok_or("note timestamp overflow")?;
    Ok(parse(now)?
        .max(next)
        .to_utc()
        .to_rfc3339_opts(SecondsFormat::Millis, true))
}

/// Only the importer can supply provenance and source dates. The webview
/// strips them from single-note requests before assigning the id.
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS), ts(optional_fields))]
pub struct NewNote {
    pub id: String,
    pub title: Option<String>,
    #[cfg_attr(feature = "bindings", ts(type = "unknown", optional))]
    pub doc: Option<serde_json::Value>,
    #[cfg_attr(feature = "bindings", ts(optional = nullable))]
    pub course_id: Option<String>,
    #[cfg_attr(feature = "bindings", ts(optional = nullable))]
    pub section_id: Option<String>,
    pub tag_ids: Option<Vec<String>>,
    #[cfg_attr(feature = "bindings", ts(optional = nullable))]
    pub import_key: Option<String>,
    pub imported_at: Option<String>,
    #[cfg_attr(feature = "bindings", ts(optional = nullable))]
    pub lecture_key: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

impl NewNote {
    pub fn build(self, now: &str) -> Result<Note, String> {
        fn bounded(s: &str, max: usize) -> bool {
            !s.is_empty() && s.encode_utf16().count() <= max
        }
        if !bounded(&self.id, 64)
            || self
                .title
                .as_ref()
                .is_some_and(|s| s.encode_utf16().count() > 500)
            || self.import_key.as_ref().is_some_and(|s| !bounded(s, 2000))
            || self.lecture_key.as_ref().is_some_and(|s| !bounded(s, 200))
        {
            return Err("invalid note input".into());
        }
        for date in [&self.created_at, &self.updated_at, &self.imported_at]
            .into_iter()
            .flatten()
        {
            DateTime::parse_from_rfc3339(date).map_err(|e| e.to_string())?;
        }
        let doc = self
            .doc
            .unwrap_or_else(|| serde_json::json!({"type":"doc","content":[{"type":"paragraph"}]}));
        let parsed = NoteDoc::from_value(doc.clone()).map_err(|e| e.to_string())?;
        Ok(Note {
            id: self.id,
            course_id: self.course_id,
            section_id: self.section_id,
            title: self
                .title
                .unwrap_or_else(|| crate::doc_text::derive_title(&parsed, "")),
            doc,
            plain_text: flatten_doc(&parsed),
            tag_ids: self.tag_ids.unwrap_or_default(),
            pinned: false,
            archived: false,
            trashed_at: None,
            order: 0,
            created_at: self.created_at.unwrap_or_else(|| now.into()),
            updated_at: self.updated_at.unwrap_or_else(|| now.into()),
            import_key: self.import_key,
            imported_at: self.imported_at,
            lecture_key: self.lecture_key,
        })
    }
}

/// Selection operations never replace document content or advance the content
/// revision. An MCP restore can therefore use the revision it just trashed.
#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum NoteSelection {
    Trash {
        ids: Vec<String>,
        trashed: bool,
        bases: Option<std::collections::HashMap<String, String>>,
    },
    Reorder {
        ids: Vec<String>,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct NotePosition {
    pub id: String,
    pub updated_at: String,
    pub trashed_at: Option<String>,
    pub order: i64,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum SelectionPlan {
    Apply {
        changes: Vec<NotePosition>,
    },
    Missing {
        note_id: String,
    },
    Invalid {
        note_id: String,
    },
    Conflict {
        note_id: String,
        expected_updated_at: String,
        actual_updated_at: String,
    },
}

impl NoteSelection {
    pub fn ids(&self) -> &[String] {
        match self {
            Self::Trash { ids, .. } | Self::Reorder { ids } => ids,
        }
    }

    pub fn plan(&self, rows: Vec<NotePosition>, now: &str) -> SelectionPlan {
        let mut current: std::collections::HashMap<_, _> =
            rows.into_iter().map(|row| (row.id.clone(), row)).collect();
        let mut changes = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (index, id) in self.ids().iter().enumerate() {
            if !seen.insert(id) {
                return SelectionPlan::Invalid {
                    note_id: id.clone(),
                };
            }
            let Some(mut row) = current.remove(id) else {
                return SelectionPlan::Missing {
                    note_id: id.clone(),
                };
            };
            match self {
                Self::Trash { trashed, bases, .. } => {
                    if let Some(bases) = bases {
                        let Some(expected) = bases.get(id) else {
                            return SelectionPlan::Invalid {
                                note_id: id.clone(),
                            };
                        };
                        if expected != &row.updated_at {
                            return SelectionPlan::Conflict {
                                note_id: id.clone(),
                                expected_updated_at: expected.clone(),
                                actual_updated_at: row.updated_at,
                            };
                        }
                    }
                    if row.trashed_at.is_some() == *trashed {
                        continue;
                    }
                    row.trashed_at = trashed.then(|| now.into());
                }
                Self::Reorder { .. } => {
                    if row.order == index as i64 {
                        continue;
                    }
                    row.order = index as i64;
                }
            }
            changes.push(row);
        }
        SelectionPlan::Apply { changes }
    }
}
