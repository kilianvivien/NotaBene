//! A note edit is based on one durable revision. The host commits the plan
//! together with its pre-edit snapshot, links, search index and journal removal.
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
}

impl NoteEdit {
    pub fn plan(self, mut note: Note, now: &str) -> Result<Option<EditPlan>, String> {
        if note.id != self.note_id || note.updated_at != self.base_updated_at {
            return Ok(None);
        }
        let patch = self.patch;
        let content = patch.title.is_some() || patch.doc.is_some();
        let editor = matches!(self.history, History::Editor { .. });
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

        // Two commands in one millisecond must never share a concurrency token.
        let parse = |s: &str| DateTime::parse_from_rfc3339(s).map_err(|e| e.to_string());
        let next = parse(&note.updated_at)?
            .checked_add_signed(chrono::Duration::milliseconds(1))
            .ok_or("note timestamp overflow")?;
        note.updated_at = parse(now)?
            .max(next)
            .to_utc()
            .to_rfc3339_opts(SecondsFormat::Millis, true);
        Ok(Some(EditPlan {
            note,
            cause,
            run_id: self.run_id,
        }))
    }
}
