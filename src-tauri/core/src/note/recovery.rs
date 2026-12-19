//! A launch prompt authorizes one particular saved revision and draft.
use super::{EditPlan, History, NoteEdit, NotePatch};
use crate::library::Note;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub note_id: String,
    #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
    pub doc: Value,
    pub title: String,
    /// Minted by the webview, deliberately: it is compared against
    /// `notes.updated_at`, which the webview also mints. Two clocks and two
    /// timestamp formats would make that comparison a coin toss.
    pub written_at: String,
}

/// A journal row that outlived its note's last save, plus enough of the note
/// to describe the choice: "recover the version from 14:32, or keep the one
/// saved at 14:29?"
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRecovery {
    pub note_id: String,
    #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
    pub doc: Value,
    pub title: String,
    pub written_at: String,
    pub note_title: String,
    pub note_updated_at: String,
}

impl PendingRecovery {
    pub fn matches(&self, note: &Note, entry: &JournalEntry) -> bool {
        note.trashed_at.is_none()
            && note.id == self.note_id
            && entry.note_id == self.note_id
            && note.updated_at == self.note_updated_at
            && entry.written_at > note.updated_at
            && entry.written_at == self.written_at
            && entry.title == self.title
            && entry.doc == self.doc
    }

    pub fn plan(
        &self,
        note: Note,
        entry: JournalEntry,
        now: &str,
    ) -> Result<Option<EditPlan>, String> {
        if !self.matches(&note, &entry) {
            return Ok(None);
        }
        NoteEdit {
            note_id: entry.note_id,
            base_updated_at: self.note_updated_at.clone(),
            patch: NotePatch {
                title: Some(entry.title),
                doc: Some(entry.doc),
                ..Default::default()
            },
            history: History::User {
                cause: Some("restore".into()),
            },
            run_id: None,
        }
        .plan(note, now)
    }
}
