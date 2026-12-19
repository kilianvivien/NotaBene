//! Whole-library export and import — the two operations behind backup and
//! restore.
//!
//! Import is the single most destructive thing the app can do, so it is the one
//! place where "all or nothing" is not a nicety. Replace mode empties every
//! table; if anything after that failed, the previous shape of this code left
//! the student with an emptied library and a partial restore, because the wipe
//! committed on its own and each re-insert opened a transaction of its own.
//! Everything now runs inside one transaction, which is why every write below
//! goes through a `*_in` helper that takes the transaction's connection rather
//! than re-locking the store.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{atomic::AtomicBool, Arc};
use std::time::Duration;

use rusqlite::backup::Backup;
use sha2::{Digest, Sha256};

use super::migrations::SCHEMA_VERSION;
use super::model::Library;
use super::model::TaskQuery;
use super::{
    assets, collections, notes, organization, tasks, vocabulary, DbError, DbResult, Store,
};
use super::{ASSETS_DIR, DATABASE_FILE, LOCK_FILE};

// Detect local writes and commits from another connection while the safety
// archive is being streamed. Never hold the writer lock across file I/O.
#[derive(Debug, PartialEq, Eq)]
pub struct BackupRevision(u64, i64);

fn revision(store: &Store, connection: &rusqlite::Connection) -> DbResult<BackupRevision> {
    Ok(BackupRevision(
        connection.total_changes()
            - store
                .semantic_changes
                .load(std::sync::atomic::Ordering::Relaxed),
        connection.query_row("PRAGMA data_version", [], |row| row.get(0))?,
    ))
}

pub fn export_library(store: &Store, app_version: &str) -> DbResult<Library> {
    export_versioned(store, app_version).map(|(library, _)| library)
}

pub fn export_versioned(store: &Store, app_version: &str) -> DbResult<(Library, BackupRevision)> {
    store.with(|connection| {
        let tx = connection.unchecked_transaction()?;
        let base = revision(store, &tx)?;
        let library = Library {
            schema_version: SCHEMA_VERSION,
            exported_at: chrono::Utc::now().to_rfc3339(),
            app_version: app_version.into(),
            courses: organization::list_courses_in(&tx)?,
            sections: organization::list_all_sections_in(&tx)?,
            notes: notes::list_all_in(&tx)?,
            tags: organization::list_tags_in(&tx)?,
            assets: assets::list_assets_in(&tx)?,
            attachments: assets::list_all_attachments_in(&tx)?,
            snapshots: notes::list_all_snapshots_in(&tx)?,
            saved_searches: collections::list_saved_searches_in(&tx)?,
            templates: collections::list_templates_in(&tx)?,
            // A backup must include Trash as well.
            tasks: tasks::list_in(
                &tx,
                &TaskQuery {
                    scope: Some("all".into()),
                    ..TaskQuery::default()
                },
            )?,
            task_note_links: tasks::list_note_links_in(&tx)?,
            course_terms: vocabulary::list_all_course_terms_in(&tx)?,
        };
        tx.commit()?;
        Ok((library, base))
    })
}

pub fn import_library(store: &Store, library: &Library, mode: &str) -> DbResult<()> {
    import_checked(store, library, mode, None, || Ok(()))
}

pub fn import_checked(
    store: &Store,
    library: &Library,
    mode: &str,
    base: Option<BackupRevision>,
    check: impl Fn() -> DbResult<()>,
) -> DbResult<()> {
    if mode != "replace" && mode != "merge" {
        return Err(DbError::Other(format!("invalid import mode {mode}")));
    }
    // The preview has already migrated and validated the envelope.
    if library.schema_version != SCHEMA_VERSION {
        return Err(DbError::Other(format!(
            "library schema v{} was not migrated to v{}",
            library.schema_version, SCHEMA_VERSION
        )));
    }

    store.tracked(crate::db::LibraryChange::Library, |transaction, history| {
        *history = Default::default();
        check()?;
        if let Some(expected) = base {
            if revision(store, transaction)? != expected {
                return Err(DbError::Other(
                    "Library changed during restore. Please retry.".into(),
                ));
            }
        }
        if mode == "replace" {
            transaction.execute_batch(
                "DELETE FROM editor_journal;
                 DELETE FROM course_terms;
                 DELETE FROM note_links;
                 DELETE FROM template_tags;
                 DELETE FROM note_tags;
                 DELETE FROM task_notes;
                 DELETE FROM task_tags;
                 DELETE FROM tasks;
                 DELETE FROM tasks_fts;
                 DELETE FROM attachments;
                 DELETE FROM snapshots;
                 DELETE FROM templates;
                 DELETE FROM saved_searches;
                 DELETE FROM notes;
                 DELETE FROM notes_fts;
                 DELETE FROM sections;
                 DELETE FROM courses;
                 DELETE FROM tags;
                 DELETE FROM assets;",
            )?;
        }

        for course in &library.courses {
            organization::upsert_course_in(transaction, course)?;
        }
        for section in &library.sections {
            organization::upsert_section_in(transaction, section)?;
        }
        for tag in &library.tags {
            organization::upsert_tag_in(transaction, tag)?;
        }
        for asset in &library.assets {
            assets::upsert_asset_in(transaction, asset)?;
        }
        for note in &library.notes {
            notes::upsert_in(transaction, note)?;
        }
        // Notes arrive in list order and link to each other in any order.
        notes::resolve_id_links_in(transaction, &library.notes)?;
        for attachment in &library.attachments {
            assets::upsert_attachment_in(transaction, attachment)?;
        }
        for snapshot in &library.snapshots {
            notes::upsert_snapshot_in(transaction, snapshot)?;
        }
        for search in &library.saved_searches {
            collections::upsert_saved_search_in(transaction, search)?;
        }
        for template in &library.templates {
            collections::upsert_template_in(transaction, template)?;
        }
        // After notes and courses: every link row has a foreign key into both.
        // Parents before children, because `tasks.parent_id` references the
        // same table and the export order is the query's, not a topological one.
        for task in library.tasks.iter().filter(|task| task.parent_id.is_none()) {
            tasks::upsert_in(transaction, task)?;
        }
        for task in library.tasks.iter().filter(|task| task.parent_id.is_some()) {
            tasks::upsert_in(transaction, task)?;
        }
        for link in &library.task_note_links {
            tasks::upsert_link_in(transaction, link)?;
        }
        // After courses, for the foreign key.
        for term in &library.course_terms {
            vocabulary::upsert_course_term_in(transaction, term)?;
        }
        check()
    })
}

/// Copy the live library into an otherwise unused destination and prove the
/// copy before exposing it under the final filenames. The source is never
/// moved or deleted: changing the setting and relaunching are separate, later
/// steps, so any failure here leaves the current library authoritative.
pub fn relocate_library(store: &Store, source_dir: &Path, destination: &Path) -> DbResult<PathBuf> {
    store.ensure_writable()?;
    if !destination.is_absolute() {
        return Err(DbError::Other(
            "LIBRARY_LOCATION_INVALID: choose an absolute folder".into(),
        ));
    }
    fs::create_dir_all(destination).map_err(io_error)?;
    let destination = fs::canonicalize(destination).map_err(io_error)?;
    let source_dir = fs::canonicalize(source_dir).map_err(io_error)?;
    if destination == source_dir {
        return Ok(destination);
    }
    if destination.starts_with(&source_dir) {
        return Err(DbError::Other(
            "LIBRARY_LOCATION_INVALID: the destination cannot be inside the current library".into(),
        ));
    }

    if destination.join(DATABASE_FILE).exists() {
        verify_existing_library(&destination)?;
        return Ok(destination);
    }

    for reserved in [ASSETS_DIR, LOCK_FILE] {
        if destination.join(reserved).exists() {
            return Err(DbError::Other(format!(
                "LIBRARY_DESTINATION_IN_USE: {reserved} already exists in that folder"
            )));
        }
    }

    let staging = destination.join(format!(
        ".notabene-relocation-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_millis()
    ));
    fs::create_dir(&staging).map_err(io_error)?;
    let result = relocate_into_staging(store, &source_dir, &destination, &staging);
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result.map(|()| destination)
}

fn verify_existing_library(destination: &Path) -> DbResult<()> {
    let target = Store::open(
        &destination.join(DATABASE_FILE),
        Arc::new(AtomicBool::new(true)),
    )
    .map_err(|error| DbError::Other(format!("LIBRARY_COPY_INVALID: {error}")))?;
    if target.is_newer()? {
        return Err(DbError::Other(
            "LIBRARY_NEWER: a newer NotaBene wrote that library".into(),
        ));
    }
    let problems = target.integrity_problems(false)?;
    if !problems.is_empty() {
        return Err(DbError::Other(format!(
            "LIBRARY_COPY_INVALID: {}",
            problems.join("; ")
        )));
    }
    let library = export_library(&target, "verification")?;
    verify_assets(&destination.join(ASSETS_DIR), &library)
}

fn relocate_into_staging(
    store: &Store,
    source_dir: &Path,
    destination: &Path,
    staging: &Path,
) -> DbResult<()> {
    let staged_database = staging.join(DATABASE_FILE);
    let staged_assets = staging.join(ASSETS_DIR);
    copy_database(store, &staged_database)?;
    copy_directory(&source_dir.join(ASSETS_DIR), &staged_assets)?;

    let target = Store::open(&staged_database, Arc::new(AtomicBool::new(false)))?;
    let problems = target.integrity_problems(false)?;
    if !problems.is_empty() {
        return Err(DbError::Other(format!(
            "LIBRARY_COPY_INVALID: {}",
            problems.join("; ")
        )));
    }
    let library = export_library(&target, "verification")?;
    verify_assets(&staged_assets, &library)?;
    target.with(|connection| {
        connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
        Ok(())
    })?;
    drop(target);
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(staging.join(format!("{DATABASE_FILE}{suffix}")));
    }

    fs::rename(&staged_database, destination.join(DATABASE_FILE)).map_err(io_error)?;
    fs::rename(&staged_assets, destination.join(ASSETS_DIR)).map_err(io_error)?;
    fs::remove_dir(staging).map_err(io_error)?;
    Ok(())
}

fn copy_database(store: &Store, destination: &Path) -> DbResult<()> {
    let mut target = rusqlite::Connection::open(destination)?;
    store.with(|source| {
        let backup = Backup::new(source, &mut target)?;
        backup.run_to_completion(128, Duration::from_millis(5), None)?;
        Ok(())
    })?;
    target.pragma_update(None, "foreign_keys", "ON")?;
    Ok(())
}

fn copy_directory(source: &Path, destination: &Path) -> DbResult<()> {
    fs::create_dir(destination).map_err(io_error)?;
    if !source.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(source).map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let kind = entry.file_type().map_err(io_error)?;
        let target = destination.join(entry.file_name());
        if kind.is_symlink() {
            return Err(DbError::Other(
                "LIBRARY_COPY_INVALID: attachment storage contains a symbolic link".into(),
            ));
        }
        if kind.is_dir() {
            copy_directory(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target).map_err(io_error)?;
        }
    }
    Ok(())
}

fn verify_assets(directory: &Path, library: &Library) -> DbResult<()> {
    for asset in &library.assets {
        if asset.id.len() < 2
            || !asset
                .id
                .chars()
                .all(|character| character.is_ascii_hexdigit())
        {
            return Err(DbError::Other(format!(
                "LIBRARY_COPY_INVALID: invalid attachment id {}",
                asset.id
            )));
        }
        let path = directory.join(&asset.id[..2]).join(&asset.id);
        let bytes = fs::read(&path).map_err(|error| {
            DbError::Other(format!(
                "LIBRARY_COPY_INVALID: could not verify attachment {}: {error}",
                asset.id
            ))
        })?;
        let digest = Sha256::digest(&bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        if digest != asset.id || i64::try_from(bytes.len()).ok() != Some(asset.bytes) {
            return Err(DbError::Other(format!(
                "LIBRARY_COPY_INVALID: attachment {} did not match its index",
                asset.id
            )));
        }
    }
    Ok(())
}

fn io_error(error: std::io::Error) -> DbError {
    DbError::Other(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::model::Note;
    use rusqlite::Connection;

    struct TempStore {
        store: Store,
        directory: std::path::PathBuf,
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    /// A timestamp alone is not unique: the clock is coarser than a
    /// nanosecond, and parallel tests starting in the same tick shared a
    /// directory (the bug `db/notes.rs` found). The counter and process id
    /// make the name unique; the timestamp only keeps leftovers apart.
    fn unique_temp_path(label: &str) -> std::path::PathBuf {
        static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock before the epoch")
            .as_nanos();
        let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "notabene-{label}-{unique}-{}-{sequence}",
            std::process::id()
        ))
    }

    fn temp_store(label: &str) -> TempStore {
        let directory = unique_temp_path(label);
        let store = Store::open(
            &directory.join("notabene.sqlite3"),
            Arc::new(AtomicBool::new(false)),
        )
        .expect("failed to open the test store");
        TempStore { store, directory }
    }

    /// A real library through SQLite, on demand: the Rust half of plan §8's
    /// "a 1.1.0 backup restores". Feed it the migrated library the webview
    /// probe writes (`NB_BACKUP_PROBE_OUT` in `realBackup.probe.test.ts`):
    /// `NB_LIBRARY_PROBE=/tmp/library.json cargo test -p notabene-store -- --ignored probe_imports`
    #[test]
    #[ignore = "needs NB_LIBRARY_PROBE pointing at a library JSON"]
    fn probe_imports_a_real_library() {
        let path = std::env::var("NB_LIBRARY_PROBE").expect("NB_LIBRARY_PROBE");
        let library: Library = serde_json::from_slice(&std::fs::read(&path).expect("library file"))
            .expect("a library the webview wrote must deserialize");
        let temp = temp_store("library-probe");
        import_library(&temp.store, &library, "replace").expect("import into SQLite");
        let back = export_library(&temp.store, "test").expect("export from SQLite");

        let counts = |library: &Library| {
            (
                library.notes.len(),
                library.courses.len(),
                library.tags.len(),
                library.tasks.len(),
                library.attachments.len(),
                library.snapshots.len(),
            )
        };
        assert_eq!(counts(&back), counts(&library));
        for note in &library.notes {
            let restored = back
                .notes
                .iter()
                .find(|entry| entry.id == note.id)
                .expect("every note survives");
            assert_eq!(restored.title, note.title);
            assert_eq!(restored.doc, note.doc, "{} changed in SQLite", note.id);
        }
        println!("SQLite round trip: {:?}", counts(&back));
    }

    fn empty_temp_dir(label: &str) -> std::path::PathBuf {
        let directory = unique_temp_path(label);
        std::fs::create_dir_all(&directory).expect("failed to create temp directory");
        directory
    }

    fn note(id: &str, course_id: Option<&str>) -> Note {
        Note {
            id: id.into(),
            course_id: course_id.map(Into::into),
            section_id: None,
            title: id.into(),
            doc: serde_json::json!({ "type": "doc", "content": [] }),
            plain_text: id.into(),
            tag_ids: Vec::new(),
            pinned: false,
            archived: false,
            trashed_at: None,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
            order: 0,
            import_key: None,
            imported_at: None,
            lecture_key: None,
        }
    }

    fn counts(store: &Store) -> (i64, i64) {
        store
            .with(|connection| {
                Ok((
                    connection.query_row("SELECT count(*) FROM notes", [], |row| row.get(0))?,
                    connection.query_row("SELECT count(*) FROM notes_fts", [], |row| row.get(0))?,
                ))
            })
            .expect("failed to count")
    }

    fn library_of(notes: Vec<Note>) -> Library {
        Library {
            schema_version: SCHEMA_VERSION,
            exported_at: "2026-01-01T00:00:00Z".into(),
            app_version: "test".into(),
            courses: Vec::new(),
            sections: Vec::new(),
            notes,
            tags: Vec::new(),
            assets: Vec::new(),
            attachments: Vec::new(),
            snapshots: Vec::new(),
            saved_searches: Vec::new(),
            templates: Vec::new(),
            tasks: Vec::new(),
            task_note_links: Vec::new(),
            course_terms: Vec::new(),
        }
    }

    #[test]
    fn safety_revision_and_last_cancellation_check_protect_replace() {
        let tmp = temp_store("restore-revision");
        let store = &tmp.store;
        let (_, base) = export_versioned(store, "test").unwrap();
        notes::upsert(store, &note("typed", None)).unwrap();
        let incoming = library_of(vec![note("restored", None)]);
        assert!(import_checked(store, &incoming, "replace", Some(base), || Ok(())).is_err());
        let (_, base) = export_versioned(store, "test").unwrap();
        let calls = std::cell::Cell::new(0);
        let stopped = import_checked(store, &incoming, "replace", Some(base), || {
            calls.set(calls.get() + 1);
            if calls.get() == 2 {
                return Err(DbError::Other("cancelled".into()));
            }
            Ok(())
        });
        assert!(stopped.is_err());
        assert_eq!(calls.get(), 2);
        assert!(notes::get(store, "typed").unwrap().is_some());
        assert!(notes::get(store, "restored").unwrap().is_none());
    }

    #[test]
    fn journal_offer_is_conditional_and_a_late_failure_preserves_the_draft() {
        use crate::db::journal;
        let tmp = temp_store("recover");
        let store = &tmp.store;
        notes::upsert(store, &note("saved", None)).unwrap();
        let mut draft = journal::JournalEntry {
            note_id: "saved".into(),
            title: "draft".into(),
            written_at: "2026-02-01T00:00:00.000Z".into(),
            doc: serde_json::json!({"type":"doc","content":[]}),
        };
        journal::write(store, &draft).unwrap();
        let old = journal::pending(store).unwrap().pop().unwrap();
        draft.doc = serde_json::json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"recovered"}]}]});
        journal::write(store, &draft).unwrap();
        let recover = |offer: &journal::PendingRecovery| {
            journal::recover(store, offer, "version", "2026-02-02T00:00:00.000Z")
        };
        assert!(!journal::discard(store, &old).unwrap());
        assert!(recover(&old).unwrap().is_none());
        let offer = journal::pending(store).unwrap().pop().unwrap();
        store.with(|conn|Ok(conn.execute_batch("CREATE TEMP TRIGGER fail_retire BEFORE DELETE ON editor_journal BEGIN SELECT RAISE(ABORT,'fail'); END;")?)).unwrap();
        assert!(recover(&offer).is_err());
        assert_eq!(journal::pending(store).unwrap().len(), 1);
        assert!(notes::list_snapshots(store, "saved").unwrap().is_empty());
        assert_eq!(notes::get(store, "saved").unwrap().unwrap().title, "saved");
        store
            .with(|conn| Ok(conn.execute_batch("DROP TRIGGER fail_retire")?))
            .unwrap();
        assert_eq!(recover(&offer).unwrap().unwrap().plain_text, "recovered");
        assert_eq!(notes::list_snapshots(store, "saved").unwrap().len(), 1);
        assert!(journal::pending(store).unwrap().is_empty());
        assert!(recover(&offer).unwrap().is_none());
    }

    /// The regression that matters most in this file. A replace-mode import
    /// that fails part way used to leave the library emptied, because the wipe
    /// had already committed by the time the failing row was reached.
    #[test]
    fn a_failed_replace_import_leaves_the_library_exactly_as_it_was() {
        let temporary = temp_store("import-rollback");
        let store = &temporary.store;
        for id in ["kept-1", "kept-2", "kept-3"] {
            notes::upsert(store, &note(id, None)).expect("failed to seed");
        }
        assert_eq!(counts(store), (3, 3));

        // The third note points at a course that does not exist. Foreign keys
        // are on, so it is refused — two notes into the re-insert.
        let incoming = library_of(vec![
            note("incoming-1", None),
            note("incoming-2", None),
            note("incoming-3", Some("no-such-course")),
        ]);

        let result = import_library(store, &incoming, "replace");

        assert!(result.is_err(), "the import should have been refused");
        assert_eq!(
            counts(store),
            (3, 3),
            "every original note, and its index row, must survive a failed restore"
        );
        let ids: Vec<String> = store
            .with(|connection| {
                let mut statement = connection.prepare("SELECT id FROM notes ORDER BY id")?;
                let rows = statement
                    .query_map([], |row| row.get(0))?
                    .collect::<rusqlite::Result<Vec<String>>>()?;
                Ok(rows)
            })
            .expect("failed to list notes");
        assert_eq!(ids, ["kept-1", "kept-2", "kept-3"]);
    }

    #[test]
    fn a_successful_replace_import_leaves_no_orphaned_index_rows() {
        let temporary = temp_store("import-replace");
        let store = &temporary.store;
        for id in ["old-1", "old-2", "old-3"] {
            notes::upsert(store, &note(id, None)).expect("failed to seed");
        }

        import_library(store, &library_of(vec![note("new-1", None)]), "replace")
            .expect("failed to import");

        assert_eq!(
            counts(store),
            (1, 1),
            "`notes_fts` stopped being an external-content table in v2, so the \
             replace batch has to clear it too — otherwise the index keeps every \
             note ever deleted and skews the bm25 ranking"
        );
    }

    #[test]
    fn merging_keeps_what_is_already_there() {
        let temporary = temp_store("import-merge");
        let store = &temporary.store;
        notes::upsert(store, &note("existing", None)).expect("failed to seed");

        import_library(store, &library_of(vec![note("incoming", None)]), "merge")
            .expect("failed to import");

        assert_eq!(counts(store), (2, 2));
    }

    #[test]
    fn purging_trash_takes_the_index_rows_with_it() {
        let temporary = temp_store("purge-trash");
        let store = &temporary.store;
        let mut trashed = note("trashed", None);
        trashed.trashed_at = Some("2026-01-01T00:00:00Z".into());
        notes::upsert(store, &trashed).expect("failed to seed");
        notes::upsert(store, &note("kept", None)).expect("failed to seed");
        assert_eq!(counts(store), (2, 2));

        let removed = notes::purge_trash(store, "2026-06-01T00:00:00Z").expect("failed to purge");

        assert_eq!(removed, 1);
        assert_eq!(
            counts(store),
            (1, 1),
            "the purged note's index row must go too"
        );
    }

    #[test]
    fn an_unmigrated_library_is_refused_rather_than_guessed_at() {
        let temporary = temp_store("import-version");
        let store = &temporary.store;
        let mut incoming = library_of(vec![note("incoming", None)]);
        incoming.schema_version = SCHEMA_VERSION - 1;

        let error = import_library(store, &incoming, "replace")
            .expect_err("an older schema must not be imported");

        assert!(error.to_string().contains("was not migrated"));
        assert_eq!(counts(store), (0, 0));
    }

    #[test]
    fn relocation_copies_a_verified_database_and_keeps_the_source() {
        let source = temp_store("relocate-source");
        notes::upsert(&source.store, &note("kept", None)).expect("failed to seed source");
        let destination = empty_temp_dir("relocate-destination");

        let relocated = relocate_library(&source.store, &source.directory, &destination)
            .expect("failed to relocate");

        assert_eq!(relocated, std::fs::canonicalize(&destination).unwrap());
        assert!(source.directory.join(DATABASE_FILE).exists());
        let copied = Store::open(
            &destination.join(DATABASE_FILE),
            Arc::new(AtomicBool::new(false)),
        )
        .expect("failed to open copied store");
        assert_eq!(notes::get(&copied, "kept").unwrap().unwrap().title, "kept");
        drop(copied);
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn relocation_never_accepts_an_invalid_existing_library() {
        let source = temp_store("relocate-collision-source");
        let destination = empty_temp_dir("relocate-collision-destination");
        std::fs::write(destination.join(DATABASE_FILE), b"not ours").unwrap();

        let error = relocate_library(&source.store, &source.directory, &destination)
            .expect_err("an invalid existing library must be refused");

        assert!(error.to_string().contains("LIBRARY_COPY_INVALID"));
        assert_eq!(
            std::fs::read(destination.join(DATABASE_FILE)).unwrap(),
            b"not ours"
        );
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn relocation_can_attach_to_a_verified_existing_library() {
        let source = temp_store("relocate-attach-source");
        notes::upsert(&source.store, &note("source", None)).unwrap();
        let destination_store = temp_store("relocate-attach-destination");
        notes::upsert(&destination_store.store, &note("destination", None)).unwrap();

        let relocated = relocate_library(
            &source.store,
            &source.directory,
            &destination_store.directory,
        )
        .expect("a valid existing library should be selectable");

        assert_eq!(
            relocated,
            std::fs::canonicalize(&destination_store.directory).unwrap()
        );
        assert!(notes::get(&source.store, "source").unwrap().is_some());
        assert!(notes::get(&destination_store.store, "destination")
            .unwrap()
            .is_some());
        assert!(notes::get(&destination_store.store, "source")
            .unwrap()
            .is_none());
    }

    /// What a build one schema ahead would leave: a version this one has never
    /// heard of, and a column it would drop on the next write.
    fn written_by_a_newer_build(label: &str) -> std::path::PathBuf {
        let source = temp_store(label);
        notes::upsert(&source.store, &note("kept", None)).unwrap();
        let path = empty_temp_dir(label).join(DATABASE_FILE);
        copy_database(&source.store, &path).unwrap();
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch("ALTER TABLE notes ADD COLUMN later TEXT DEFAULT 'x';")
            .unwrap();
        connection
            .pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        path
    }

    #[test]
    fn a_library_from_a_newer_build_is_read_and_never_written() {
        let path = written_by_a_newer_build("newer");
        let read_only = Arc::new(AtomicBool::new(false));
        let store = Store::open(&path, Arc::clone(&read_only)).unwrap();

        assert!(store.is_newer().unwrap());
        assert!(read_only.load(std::sync::atomic::Ordering::Acquire));
        assert_eq!(notes::get(&store, "kept").unwrap().unwrap().title, "kept");
        assert!(matches!(
            notes::upsert(&store, &note("kept", None)),
            Err(DbError::ReadOnly)
        ));
        // Past `transact`, too: SQLite itself refuses.
        let bare = store.with(|connection| {
            connection.execute("UPDATE notes SET title = 'lost'", [])?;
            Ok(())
        });
        assert!(matches!(bare, Err(DbError::ReadOnly)));
        drop(store);

        // Opened read-only from the start, because another Mac holds the lock.
        Store::open(&path, Arc::new(AtomicBool::new(true))).expect("still readable");

        let connection = Connection::open(&path).unwrap();
        let (title, later): (String, String) = connection
            .query_row("SELECT title, later FROM notes", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!((title.as_str(), later.as_str()), ("kept", "x"));
        drop(connection);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn the_current_schema_is_not_mistaken_for_a_newer_one() {
        let source = temp_store("current");
        assert!(!source.store.is_newer().unwrap());
        assert!(!source.store.is_read_only());
    }

    #[test]
    fn relocation_refuses_a_library_from_a_newer_build() {
        let path = written_by_a_newer_build("newer-relocate");
        let source = temp_store("newer-relocate-source");
        let destination = path.parent().unwrap();
        let error = relocate_library(&source.store, &source.directory, destination).unwrap_err();
        assert!(error.to_string().contains("LIBRARY_NEWER"));
        std::fs::remove_dir_all(destination).unwrap();
    }

    /// Every row of every table, by the columns `like` has, in a stable order.
    fn rows_by_table(
        connection: &Connection,
        like: &std::collections::BTreeMap<String, Vec<String>>,
    ) -> std::collections::BTreeMap<String, Vec<String>> {
        like.iter()
            .map(|(table, columns)| {
                let list = columns
                    .iter()
                    .map(|column| format!("quote(\"{column}\")"))
                    .collect::<Vec<_>>()
                    .join(" || '|' || ");
                let mut rows = connection
                    .prepare(&format!("SELECT {list} FROM \"{table}\""))
                    .unwrap()
                    .query_map([], |row| row.get::<_, String>(0))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                rows.sort();
                (table.clone(), rows)
            })
            .collect()
    }

    fn columns_by_table(
        connection: &Connection,
    ) -> std::collections::BTreeMap<String, Vec<String>> {
        let tables = connection
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        tables
            .into_iter()
            .map(|table| {
                let columns = connection
                    .prepare(&format!("PRAGMA table_info(\"{table}\")"))
                    .unwrap()
                    .query_map([], |row| row.get::<_, String>(1))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                (table, columns)
            })
            .collect()
    }

    /// A real library through the real upgrade, on demand: nothing that was
    /// there may change, and what comes out must survive an export and import.
    /// Works on its own copy and prints counts only — a library is somebody's
    /// notes. `NB_LIBRARY_PROBE=<folder> cargo test -p notabene-store real_library -- --ignored
    /// --nocapture`; `NB_LIBRARY_PROBE_IMPORT` adds a library JSON to import.
    #[test]
    #[ignore = "needs NB_LIBRARY_PROBE pointing at a folder holding a library"]
    fn a_real_library_upgrades_and_round_trips() {
        let source = std::path::PathBuf::from(std::env::var("NB_LIBRARY_PROBE").unwrap());
        let work = unique_temp_path("library-probe");
        fs::create_dir_all(&work).unwrap();
        for suffix in ["", "-wal"] {
            let name = format!("{DATABASE_FILE}{suffix}");
            if source.join(&name).exists() {
                fs::copy(source.join(&name), work.join(&name)).unwrap();
            }
        }
        let path = work.join(DATABASE_FILE);
        let (from, columns, before) = {
            let connection = Connection::open(&path).unwrap();
            let from: i64 = connection
                .query_row("PRAGMA user_version", [], |row| row.get(0))
                .unwrap();
            let columns = columns_by_table(&connection);
            let before = rows_by_table(&connection, &columns);
            (from, columns, before)
        };

        let writable = || Arc::new(AtomicBool::new(false));
        let store = Store::open(&path, writable()).unwrap();
        let check = |store: &Store| {
            assert!(store.integrity_problems(false).unwrap().is_empty());
            store
                .with(|connection| {
                    let broken: i64 = connection.query_row(
                        "SELECT count(*) FROM pragma_foreign_key_check",
                        [],
                        |row| row.get(0),
                    )?;
                    assert_eq!(broken, 0, "broken foreign keys");
                    connection.execute_batch(
                        "INSERT INTO notes_fts(notes_fts) VALUES('integrity-check');",
                    )?;
                    Ok(())
                })
                .unwrap();
        };
        check(&store);
        let after = store
            .with(|connection| Ok(rows_by_table(connection, &columns)))
            .unwrap();
        for (table, rows) in &before {
            assert!(rows == &after[table], "{table} changed in the upgrade");
        }

        // Opening it again migrates nothing.
        drop(store);
        let store = Store::open(&path, writable()).unwrap();
        let exported = export_library(&store, "test").unwrap();
        if let Ok(out) = std::env::var("NB_LIBRARY_PROBE_OUT") {
            fs::write(out, serde_json::to_vec(&exported).unwrap()).unwrap();
        }
        let highlights: usize = exported
            .attachments
            .iter()
            .map(|a| a.annotations.len())
            .sum();
        println!(
            "v{from} -> v{SCHEMA_VERSION}: {} tables, {} rows unchanged; {} notes, {} highlights",
            before.len(),
            before.values().map(Vec::len).sum::<usize>(),
            exported.notes.len(),
            highlights
        );

        let mut libraries = vec![exported];
        if let Ok(json) = std::env::var("NB_LIBRARY_PROBE_IMPORT") {
            libraries.push(serde_json::from_slice(&fs::read(json).unwrap()).unwrap());
        }
        for (index, library) in libraries.iter().enumerate() {
            let fresh =
                Store::open(&work.join(format!("restored-{index}.sqlite3")), writable()).unwrap();
            import_library(&fresh, library, "replace").unwrap();
            check(&fresh);
            let normal = |library: &Library| {
                let mut value = serde_json::to_value(library).unwrap();
                for (key, list) in value.as_object_mut().unwrap() {
                    // Sorted: the queries order by dates and titles that tie.
                    if let Some(list) = list.as_array_mut() {
                        list.sort_by_key(|entry| entry.to_string());
                    }
                    if key == "exportedAt" || key == "appVersion" {
                        *list = serde_json::Value::Null;
                    }
                }
                value
            };
            let (want, got) = (
                normal(library),
                normal(&export_library(&fresh, "test").unwrap()),
            );
            for (key, value) in want.as_object().unwrap() {
                assert!(
                    value == &got[key],
                    "{key} changed across export and import ({index})"
                );
            }
            if index == 0 {
                // Derived, so not in the export: it must come out the same.
                let links = |store: &Store| {
                    let only = columns.iter().filter(|(table, _)| *table == "note_links");
                    let only = only.map(|(t, c)| (t.clone(), c.clone())).collect();
                    store
                        .with(|connection| Ok(rows_by_table(connection, &only)))
                        .unwrap()
                };
                assert!(
                    links(&store) == links(&fresh),
                    "links changed in the restore"
                );
            }
            println!("restored {index}: identical");
        }
        let _ = fs::remove_dir_all(&work);
    }
}
