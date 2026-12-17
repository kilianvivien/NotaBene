//! Asset metadata and note attachments. Blob bytes live in the app-data
//! directory; SQLite stores only content hashes and metadata.

use rusqlite::OptionalExtension;
use std::collections::HashSet;

use rusqlite::{params, Connection};
use serde_json::Value;

use super::model::{Asset, Attachment, PdfAnnotation, RecordingUsage};
use super::{notes, DbResult, Store};

fn asset_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Asset> {
    Ok(Asset {
        id: row.get(0)?,
        mime: row.get(1)?,
        bytes: row.get(2)?,
        width: row.get(3)?,
        height: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn attachment_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Attachment> {
    let raw: String = row.get(5)?;
    let annotations: Vec<PdfAnnotation> = serde_json::from_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            raw.len(),
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })?;
    Ok(Attachment {
        id: row.get(0)?,
        note_id: row.get(1)?,
        asset_id: row.get(2)?,
        name: row.get(3)?,
        created_at: row.get(4)?,
        annotations,
        url: row.get(6)?,
        fetched_at: row.get(7)?,
        imported_annotation_keys: {
            let raw: String = row.get(8)?;
            serde_json::from_str(&raw).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    raw.len(),
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?
        },
    })
}

pub fn upsert_asset(store: &Store, asset: &Asset) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Assets, |connection| {
        upsert_asset_in(connection, asset)
    })
}

pub(crate) fn upsert_asset_in(connection: &Connection, asset: &Asset) -> DbResult<()> {
    connection.execute(
        "INSERT INTO assets (id, mime, bytes, width, height, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
           mime = excluded.mime,
           bytes = excluded.bytes,
           width = COALESCE(excluded.width, assets.width),
           height = COALESCE(excluded.height, assets.height)",
        params![
            asset.id,
            asset.mime,
            asset.bytes,
            asset.width,
            asset.height,
            asset.created_at
        ],
    )?;
    Ok(())
}

pub fn stat(store: &Store, asset_id: &str) -> DbResult<Option<Asset>> {
    store.with(|connection| {
        let mut statement = connection.prepare(
            "SELECT id, mime, bytes, width, height, created_at
             FROM assets WHERE id = ?1",
        )?;
        let mut rows = statement.query([asset_id])?;
        Ok(rows.next()?.map(asset_from_row).transpose()?)
    })
}

pub fn list_assets(store: &Store) -> DbResult<Vec<Asset>> {
    store.with(list_assets_in)
}

pub(crate) fn list_assets_in(connection: &Connection) -> DbResult<Vec<Asset>> {
    let mut statement = connection.prepare(
        "SELECT id, mime, bytes, width, height, created_at
             FROM assets ORDER BY created_at",
    )?;
    let rows = statement
        .query_map([], asset_from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub(crate) fn list_all_attachments_in(connection: &Connection) -> DbResult<Vec<Attachment>> {
    let mut statement = connection.prepare(
        "SELECT id, note_id, asset_id, name, created_at, annotations_json, url, fetched_at, imported_annotation_keys_json
         FROM attachments ORDER BY created_at",
    )?;
    let rows = statement
        .query_map([], attachment_from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn list_attachments(store: &Store, note_id: &str) -> DbResult<Vec<Attachment>> {
    store.with(|connection| list_attachments_in(connection, note_id))
}

fn list_attachments_in(connection: &Connection, note_id: &str) -> DbResult<Vec<Attachment>> {
    let mut statement = connection.prepare(
        "SELECT id, note_id, asset_id, name, created_at, annotations_json, url, fetched_at, imported_annotation_keys_json
         FROM attachments WHERE note_id = ?1 ORDER BY created_at",
    )?;
    let rows = statement
        .query_map([note_id], attachment_from_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// The attachments of a note that exists; `None` when it does not.
pub fn note_attachments(store: &Store, note_id: &str) -> DbResult<Option<Vec<Attachment>>> {
    store.with(|connection| {
        let tx = connection.unchecked_transaction()?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM notes WHERE id = ?)",
            [note_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(None);
        }
        let attachments = list_attachments_in(&tx, note_id)?;
        tx.commit()?;
        Ok(Some(attachments))
    })
}

/// Audio attachments on notes outside Trash, for the compaction picker.
pub fn list_recordings(store: &Store) -> DbResult<Vec<RecordingUsage>> {
    store.with(|connection| {
        let mut statement = connection.prepare(
            "SELECT attachments.id, attachments.note_id, notes.course_id,
                    assets.id, assets.mime, assets.bytes
             FROM attachments
             JOIN assets ON assets.id = attachments.asset_id
             JOIN notes ON notes.id = attachments.note_id
             WHERE assets.mime LIKE 'audio/%' AND notes.trashed_at IS NULL
             ORDER BY attachments.created_at",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok(RecordingUsage {
                    attachment_id: row.get(0)?,
                    note_id: row.get(1)?,
                    course_id: row.get(2)?,
                    asset_id: row.get(3)?,
                    mime: row.get(4)?,
                    bytes: row.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    })
}

pub(crate) fn attachment_in(connection: &Connection, id: &str) -> DbResult<Option<Attachment>> {
    Ok(connection
        .query_row(
            "SELECT id, note_id, asset_id, name, created_at, annotations_json, url,
         fetched_at, imported_annotation_keys_json FROM attachments WHERE id=?1",
            [id],
            attachment_from_row,
        )
        .optional()?)
}

/// A late PDF read must not undo an edit, replacement or deletion.
pub fn save_annotations(
    store: &Store,
    expected: &Attachment,
    updated: &Attachment,
) -> DbResult<bool> {
    store.write(super::LibraryChange::Attachments, |tx| {
        let current = attachment_in(tx, &expected.id)?;
        if current.as_ref() != Some(expected)
            || expected.id != updated.id
            || expected.note_id != updated.note_id
        {
            return Ok(false);
        }
        if expected != updated {
            upsert_attachment_in(tx, updated)?;
        }
        Ok(true)
    })
}

pub fn upsert_attachment(store: &Store, attachment: &Attachment) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Attachments, |transaction| {
        upsert_attachment_in(transaction, attachment)
    })
}

pub fn replace_recording_asset(store: &Store, previous: &str, replacement: &str) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Attachments, |transaction| {
        // A transcript follows its lecture by asset ID, even after a note
        // comes back from Trash. Repoint every current reference together.
        let changed = transaction.execute(
            "UPDATE attachments SET asset_id = ?2 WHERE asset_id = ?1
             AND (SELECT COUNT(*) FROM assets WHERE id IN (?1, ?2) AND mime LIKE 'audio/%') = 2",
            params![previous, replacement],
        )?;
        if changed == 0 {
            return Err(super::DbError::Other(
                "No recording references were replaced".into(),
            ));
        }
        Ok(())
    })
}

pub(crate) fn upsert_attachment_in(
    connection: &Connection,
    attachment: &Attachment,
) -> DbResult<()> {
    let previous_note_id = connection
        .query_row(
            "SELECT note_id FROM attachments WHERE id = ?",
            [&attachment.id],
            |row| row.get::<_, String>(0),
        )
        .ok();
    let annotations = serde_json::to_string(&attachment.annotations)?;
    let imported_keys = serde_json::to_string(&attachment.imported_annotation_keys)?;
    connection.execute(
        "INSERT INTO attachments (id, note_id, asset_id, name, created_at, annotations_json, url, fetched_at, imported_annotation_keys_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
           note_id = excluded.note_id,
           asset_id = excluded.asset_id,
           name = excluded.name,
           annotations_json = excluded.annotations_json,
           url = excluded.url,
           fetched_at = excluded.fetched_at,
           imported_annotation_keys_json = excluded.imported_annotation_keys_json",
        params![
            attachment.id,
            attachment.note_id,
            attachment.asset_id,
            attachment.name,
            attachment.created_at,
            annotations,
            attachment.url,
            attachment.fetched_at,
            imported_keys
        ],
    )?;
    notes::reindex_note(connection, &attachment.note_id)?;
    if let Some(previous) = previous_note_id.filter(|id| id != &attachment.note_id) {
        notes::reindex_note(connection, &previous)?;
    }
    Ok(())
}

pub fn delete_attachment(store: &Store, attachment_id: &str) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Attachments, |connection| {
        let note_id = connection
            .query_row(
                "SELECT note_id FROM attachments WHERE id = ?1",
                [attachment_id],
                |row| row.get::<_, String>(0),
            )
            .ok();
        connection.execute("DELETE FROM attachments WHERE id = ?1", [attachment_id])?;
        if let Some(note_id) = note_id {
            notes::reindex_note(connection, &note_id)?;
        }
        Ok(())
    })
}

/// Remove unreferenced metadata and return the ids whose files can be removed.
/// Attachments are always references even if the caller only supplied ids from
/// document nodes.
fn collect_asset_ids(value: &Value, referenced: &mut HashSet<String>) {
    match value {
        Value::Object(object) => {
            if let Some(Value::String(id)) = object.get("assetId") {
                referenced.insert(id.clone());
            }
            for child in object.values() {
                collect_asset_ids(child, referenced);
            }
        }
        Value::Array(array) => {
            for child in array {
                collect_asset_ids(child, referenced);
            }
        }
        _ => {}
    }
}

pub fn collect_garbage(store: &Store) -> DbResult<Vec<(String, i64)>> {
    store.write(crate::db::LibraryChange::Assets, |transaction| {
        let mut referenced = HashSet::new();
        let mut documents = transaction.prepare(
            "SELECT doc_json FROM notes
             UNION ALL SELECT doc_json FROM snapshots
             UNION ALL SELECT doc_json FROM templates
             UNION ALL SELECT doc_json FROM editor_journal",
        )?;
        let rows = documents.query_map([], |row| row.get::<_, String>(0))?;
        for raw in rows {
            let document: Value = serde_json::from_str(&raw?)?;
            collect_asset_ids(&document, &mut referenced);
        }

        let mut statement = transaction.prepare(
            "SELECT id, bytes FROM assets
             WHERE id NOT IN (SELECT asset_id FROM attachments)",
        )?;
        let candidates = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let removed: Vec<(String, i64)> = candidates
            .into_iter()
            .filter(|(id, _)| !referenced.contains(id))
            .collect();
        for (id, _) in &removed {
            transaction.execute("DELETE FROM assets WHERE id = ?1", [id])?;
        }
        Ok(removed)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::model::{PdfAnnotation, PdfAnnotationRect};

    struct TempStore {
        store: Store,
        directory: std::path::PathBuf,
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    fn temp_store() -> TempStore {
        // A timestamp alone is not unique: the clock is coarser than a
        // nanosecond, and parallel tests starting in the same tick shared a
        // database (the bug `db/notes.rs` found). The counter and process id
        // make the name unique; the timestamp only keeps leftovers apart.
        static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock before epoch")
            .as_nanos();
        let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!(
            "notabene-assets-{unique}-{}-{sequence}",
            std::process::id()
        ));
        let store = Store::open(
            &directory.join("notabene.sqlite3"),
            std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        )
        .expect("open store");
        TempStore { store, directory }
    }

    #[test]
    fn compaction_picker_omits_trash_but_replacement_updates_every_copy_atomically() {
        let temporary = temp_store();
        let store = &temporary.store;
        store
            .with(|connection| {
                for (id, mime) in [
                    ("lecture", "audio/mp4"),
                    ("compact", "audio/mp4"),
                    ("slide", "image/png"),
                ] {
                    connection.execute(
                        "INSERT INTO assets (id, mime, bytes, created_at)
                         VALUES (?1, ?2, 1000, '2026-01-01T00:00:00Z')",
                        [id, mime],
                    )?;
                }
                for (id, trashed) in [("live", None), ("binned", Some("2026-02-01T00:00:00Z"))] {
                    connection.execute(
                        "INSERT INTO notes
                         (id, doc_json, plain_text, created_at, updated_at, trashed_at)
                         VALUES (?1, '{}', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?2)",
                        params![id, trashed],
                    )?;
                }
                for (id, note, asset) in [
                    ("rec", "live", "lecture"),
                    ("copy", "live", "lecture"),
                    ("pic", "live", "slide"),
                    ("old", "binned", "lecture"),
                ] {
                    connection.execute(
                        "INSERT INTO attachments (id, note_id, asset_id, name, created_at, annotations_json)
                         VALUES (?1, ?2, ?3, 'x', '2026-01-01T00:00:00Z', '[]')",
                        [id, note, asset],
                    )?;
                }
                Ok(())
            })
            .unwrap();
        let ids: Vec<_> = list_recordings(store)
            .unwrap()
            .into_iter()
            .map(|row| (row.attachment_id, row.asset_id, row.bytes))
            .collect();
        assert_eq!(
            ids,
            vec![
                ("rec".into(), "lecture".into(), 1000),
                ("copy".into(), "lecture".into(), 1000)
            ]
        );

        store
            .with(|connection| {
                connection.execute_batch(
                    "CREATE TRIGGER reject_copy BEFORE UPDATE OF asset_id ON attachments
                 WHEN OLD.id = 'old' BEGIN SELECT RAISE(FAIL, 'test write failure'); END;",
                )?;
                Ok(())
            })
            .unwrap();
        assert!(replace_recording_asset(store, "lecture", "compact").is_err());
        assert!(list_recordings(store)
            .unwrap()
            .iter()
            .all(|row| row.asset_id == "lecture"));
        store
            .with(|connection| {
                connection.execute_batch("DROP TRIGGER reject_copy")?;
                Ok(())
            })
            .unwrap();

        replace_recording_asset(store, "lecture", "compact").unwrap();
        for note_id in ["live", "binned"] {
            for attachment in list_attachments(store, note_id).unwrap() {
                let expected = if attachment.id == "pic" {
                    "slide"
                } else {
                    "compact"
                };
                assert_eq!(attachment.asset_id, expected);
            }
        }
    }

    #[test]
    fn garbage_collection_preserves_every_durable_document_reference() {
        let temporary = temp_store();
        let store = &temporary.store;
        store
            .with(|connection| {
                for id in ["live", "snapshot", "template", "journal", "orphan"] {
                    connection.execute(
                        "INSERT INTO assets (id, mime, bytes, created_at)
                         VALUES (?1, 'image/png', 10, '2026-01-01T00:00:00Z')",
                        [id],
                    )?;
                }
                connection.execute(
                    "INSERT INTO notes
                     (id, doc_json, plain_text, created_at, updated_at)
                     VALUES ('note', ?1, '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                    [r#"{"type":"doc","content":[{"attrs":{"assetId":"live"}}]}"#],
                )?;
                connection.execute(
                    "INSERT INTO snapshots (id, note_id, doc_json, cause, created_at)
                     VALUES ('snap', 'note', ?1, 'auto', '2026-01-01T00:00:00Z')",
                    [r#"{"attrs":{"assetId":"snapshot"}}"#],
                )?;
                connection.execute(
                    "INSERT INTO templates (id, name, doc_json) VALUES ('tpl', 'Template', ?1)",
                    [r#"{"attrs":{"assetId":"template"}}"#],
                )?;
                connection.execute(
                    "INSERT INTO editor_journal (note_id, doc_json, title, written_at)
                     VALUES ('note', ?1, '', '2026-01-01T00:00:01Z')",
                    [r#"{"attrs":{"assetId":"journal"}}"#],
                )?;
                Ok(())
            })
            .expect("seed store");

        let removed = collect_garbage(store).expect("collect garbage");

        assert_eq!(removed, vec![("orphan".into(), 10)]);
        assert_eq!(list_assets(store).expect("list assets").len(), 4);
    }

    #[test]
    fn pdf_annotations_round_trip_with_their_attachment() {
        let temporary = temp_store();
        let store = &temporary.store;
        store
            .with(|connection| {
                connection.execute(
                    "INSERT INTO notes
                     (id, doc_json, plain_text, created_at, updated_at)
                     VALUES ('note', '{\"type\":\"doc\",\"content\":[]}', '', ?1, ?1)",
                    ["2026-08-12T08:00:00Z"],
                )?;
                connection.execute(
                    "INSERT INTO assets (id, mime, bytes, created_at)
                     VALUES ('asset', 'application/pdf', 10, ?1)",
                    ["2026-08-12T08:00:00Z"],
                )?;
                Ok(())
            })
            .expect("seed attachment parents");
        let attachment = Attachment {
            id: "attachment".into(),
            note_id: "note".into(),
            asset_id: "asset".into(),
            name: "paper.pdf".into(),
            created_at: "2026-08-12T08:00:00Z".into(),
            url: None,
            fetched_at: None,
            imported_annotation_keys: Vec::new(),
            annotations: vec![PdfAnnotation {
                id: "highlight".into(),
                page: 2,
                rects: vec![PdfAnnotationRect {
                    x1: 10.0,
                    y1: 20.0,
                    x2: 90.0,
                    y2: 32.0,
                }],
                text: "A cited passage".into(),
                comment: "Use in the introduction".into(),
                color: "yellow".into(),
                created_at: "2026-08-12T08:00:00Z".into(),
                updated_at: "2026-08-12T08:00:00Z".into(),
                origin: "notabene".into(),
                external_key: None,
                imported_at: None,
            }],
        };

        upsert_attachment(store, &attachment).expect("save attachment");
        let rows = list_attachments(store, "note").expect("load attachment");

        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].annotations.len(), 1);
        assert_eq!(rows[0].annotations[0].text, "A cited passage");
        assert_eq!(rows[0].annotations[0].rects[0].x2, 90.0);
        let mut edited = attachment.clone();
        edited.annotations[0].comment = "corrected".into();
        assert!(save_annotations(store, &attachment, &edited).unwrap());
        assert!(!save_annotations(store, &attachment, &attachment).unwrap());
        assert_eq!(
            list_attachments(store, "note").unwrap(),
            vec![edited.clone()]
        );
        delete_attachment(store, &attachment.id).unwrap();
        assert!(!save_annotations(store, &edited, &attachment).unwrap());
        assert!(list_attachments(store, "note").unwrap().is_empty());
    }
}
