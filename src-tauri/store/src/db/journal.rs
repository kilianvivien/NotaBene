//! The editor journal — the last line of defence against a lost keystroke.
//!
//! Autosave already bounds loss to five seconds (`editorStore.ts`). This table
//! bounds it much tighter: the editor writes in-flight document state here on
//! every keystroke batch, ahead of the debounced save. A row survives a force
//! quit, and at launch any row *newer than the note it belongs to* is offered
//! back to the user.
//!
//! `notes::upsert` deletes a note's journal row in the same transaction as the
//! save, so a row can only outlive a save by being newer than it.

use super::{notes, DbResult, Store};
pub use notabene_core::note::recovery::{JournalEntry, PendingRecovery};
use rusqlite::{params, Connection, OptionalExtension};

pub fn write(store: &Store, entry: &JournalEntry) -> DbResult<()> {
    store.write(super::LibraryChange::Journal, |tx| write_in(tx, entry))
}

pub fn write_steps(
    store: &Store,
    change: notabene_core::note::steps::EditorChange,
    now: &str,
) -> DbResult<bool> {
    store.write(super::LibraryChange::Journal, |tx| {
        let Some(current) = notes::get_in(tx, &change.note_id)? else {
            return Ok(false);
        };
        let Some(entry) = change
            .journal(current, now)
            .map_err(super::DbError::Other)?
        else {
            return Ok(false);
        };
        write_in(tx, &entry)?;
        Ok(true)
    })
}

fn write_in(connection: &Connection, entry: &JournalEntry) -> DbResult<()> {
    let doc_json = serde_json::to_string(&entry.doc)?;
    connection.execute(
        "INSERT INTO editor_journal (note_id, doc_json, title, written_at) \
             VALUES (?1, ?2, ?3, ?4) \
             ON CONFLICT(note_id) DO UPDATE SET \
             doc_json = excluded.doc_json, title = excluded.title, \
             written_at = excluded.written_at",
        params![entry.note_id, doc_json, entry.title, entry.written_at],
    )?;
    Ok(())
}

/// Rows worth offering back. Trashed notes are excluded — recovering into the
/// bin would be an odd thing to prompt someone with at launch.
pub fn pending(store: &Store) -> DbResult<Vec<PendingRecovery>> {
    store.with(|connection| {
        let mut statement = connection.prepare(
            "SELECT j.note_id, j.doc_json, j.title, j.written_at, n.title, n.updated_at \
             FROM editor_journal j JOIN notes n ON n.id = j.note_id \
             WHERE j.written_at > n.updated_at AND n.trashed_at IS NULL \
             ORDER BY j.written_at DESC",
        )?;

        let rows = statement
            .query_map([], |row| {
                let doc_json: String = row.get(1)?;
                Ok((
                    row.get::<_, String>(0)?,
                    doc_json,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        rows.into_iter()
            .map(
                |(note_id, doc_json, title, written_at, note_title, note_updated_at)| {
                    Ok(PendingRecovery {
                        note_id,
                        doc: serde_json::from_str(&doc_json)?,
                        title,
                        written_at,
                        note_title,
                        note_updated_at,
                    })
                },
            )
            .collect()
    })
}

fn current(tx: &Connection, id: &str) -> DbResult<Option<(super::model::Note, JournalEntry)>> {
    let Some(note) = notes::get_in(tx, id)? else {
        return Ok(None);
    };
    let Some((doc, title, written_at)) = tx
        .query_row(
            "SELECT doc_json,title,written_at FROM editor_journal WHERE note_id=?",
            [id],
            |row| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
    else {
        return Ok(None);
    };
    Ok(Some((
        note,
        JournalEntry {
            note_id: id.into(),
            doc: serde_json::from_str(&doc)?,
            title,
            written_at,
        },
    )))
}

pub fn recover(
    store: &Store,
    offer: &PendingRecovery,
    snapshot_id: &str,
    now: &str,
) -> DbResult<Option<super::model::Note>> {
    store.tracked(super::LibraryChange::Notes, |tx, history| {
        let Some((note, entry)) = current(tx, &offer.note_id)? else {
            return Ok(None);
        };
        let plan = offer
            .plan(note.clone(), entry, now)
            .map_err(super::DbError::Other)?;
        if let Some(plan) = &plan {
            history.record(&note, &plan.note, None);
        }
        notes::commit_edit(tx, plan, snapshot_id, &offer.note_updated_at)
    })
}

pub fn discard(store: &Store, offer: &PendingRecovery) -> DbResult<bool> {
    store.write(super::LibraryChange::Journal, |tx| {
        let Some((note, entry)) = current(tx, &offer.note_id)? else {
            return Ok(false);
        };
        if !offer.matches(&note, &entry) {
            return Ok(false);
        }
        Ok(tx.execute(
            "DELETE FROM editor_journal WHERE note_id=?",
            [&offer.note_id],
        )? == 1)
    })
}
