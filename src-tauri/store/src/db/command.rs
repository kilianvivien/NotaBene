//! Resolve state-dependent record commands under the same lock as the write.
use super::{assets, collections, vocabulary, DbError, DbResult, LibraryChange, Store};
use notabene_core::command::{RecordCommand, RecordResult};

pub fn execute(store: &Store, command: RecordCommand, now: &str) -> DbResult<RecordResult> {
    use RecordCommand::*;
    let domain = match &command {
        SaveSearch { .. } => LibraryChange::SavedSearches,
        SaveTemplate { .. } => LibraryChange::Templates,
        SetTerm { .. } => LibraryChange::Vocabulary,
        Attach { .. } | RefreshLink { .. } => LibraryChange::Attachments,
    };
    store.write(domain, |tx| {
        let mut terms = Vec::new();
        let mut current = None;
        match &command {
            SetTerm { course_id, .. } => terms = vocabulary::terms_in(tx, course_id)?,
            RefreshLink { id, .. } => current = assets::attachment_in(tx, id)?,
            _ => {}
        }
        let result = command.plan(terms, current, now).map_err(DbError::Other)?;
        match &result {
            RecordResult::Search(row) => collections::upsert_saved_search_in(tx, row)?,
            RecordResult::Template(row) => collections::upsert_template_in(tx, row)?,
            RecordResult::Term(row) => vocabulary::upsert_course_term_in(tx, row)?,
            RecordResult::Unchanged(_) => {}
            RecordResult::Attachment(row) => assets::upsert_attachment_in(tx, row)?,
        }
        Ok(result)
    })
}
