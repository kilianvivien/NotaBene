//! The note store: SQLite, owned entirely by the Rust side.
//!
//! One connection, behind a mutex. That is not a performance compromise — a
//! single-user desktop app never has enough concurrency for a pool to pay for
//! itself, and serialising writes is exactly what makes "never lose a
//! keystroke" easy to reason about.

pub const DATABASE_FILE: &str = "notabene.sqlite3";
pub const ASSETS_DIR: &str = "assets";
pub const LOCK_FILE: &str = ".notabene-library.lock";

pub mod assets;
pub mod collections;
pub mod command;
pub mod graph;
pub mod journal;
pub mod migrations;
pub mod model;
pub mod notes;
pub mod organization;
pub mod pdf_index;
pub mod related;
pub mod semantic;
pub mod spelling;
pub mod tasks;
pub mod transfer;
pub mod vocabulary;

use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

use rusqlite::{Connection, OpenFlags};

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Other(String),
    #[error("LIBRARY_READ_ONLY: This library is open read-only because another Mac is using it, or a newer NotaBene wrote it")]
    ReadOnly,
}

/// Tauri commands must return something serialisable; a plain string is what
/// the TypeScript adapter surfaces to the user.
impl serde::Serialize for DbError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub type DbResult<T> = Result<T, DbError>;

/// Invalidation domains only. Never put document contents or credentials on
/// the window event bus.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum LibraryChange {
    Notes,
    /// The editor saved the text or title of the note it holds. It knows what
    /// it wrote, so nothing has to read the note or its list back.
    NoteEdited(String),
    Review,
    Tasks,
    TaskUpdated(String),
    TaskLinks,
    Courses,
    CourseDeleted,
    Sections(String),
    SectionDeleted,
    Tags,
    TagLinks,
    Attachments,
    Assets,
    PdfIndex,
    Snapshots,
    Journal,
    Templates,
    SavedSearches,
    Vocabulary,
    Library,
}

#[derive(Clone)]
pub struct Store {
    // Derived writes on this connection must not invalidate a restore preview.
    semantic_changes: Arc<std::sync::atomic::AtomicU64>,
    history: Arc<Mutex<notabene_core::note::undo::UndoHistory>>,
    connection: Arc<Mutex<Connection>>,
    notify: Option<Arc<dyn Fn(LibraryChange) + Send + Sync>>,
    read_only: Arc<AtomicBool>,
}

impl Store {
    pub fn open(path: &PathBuf, read_only: Arc<AtomicBool>) -> DbResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|err| DbError::Other(err.to_string()))?;
        }
        let mut is_read_only = read_only.load(Ordering::Acquire);
        let connection = if is_read_only {
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?
        } else {
            Connection::open(path)?
        };

        // Before anything is written: this build cannot keep fields it has
        // never heard of, so a library from a newer one is only read.
        if migrations::version_of(&connection)? > migrations::SCHEMA_VERSION {
            is_read_only = true;
            read_only.store(true, Ordering::Release);
        }

        // WAL is what makes a hard kill survivable: committed transactions are
        // in the log before the app is told the write succeeded. NORMAL sync
        // is the right trade here — a power cut can cost the last transaction,
        // and the editor journal covers that gap.
        if !is_read_only {
            connection.pragma_update(None, "journal_mode", "WAL")?;
            connection.pragma_update(None, "synchronous", "NORMAL")?;
        } else {
            connection.pragma_update(None, "query_only", true)?;
        }
        connection.pragma_update(None, "foreign_keys", "ON")?;
        // Let a blocked write wait rather than fail; nothing here holds a lock
        // for long.
        connection.busy_timeout(std::time::Duration::from_secs(5))?;

        let store = Self {
            connection: Arc::new(Mutex::new(connection)),
            read_only,
            semantic_changes: Default::default(),
            notify: None,
            history: Default::default(),
        };
        if is_read_only {
            migrations::validate_readable(&store)?;
        } else {
            migrations::run(&store)?;
        }
        Ok(store)
    }

    /// Install before sharing the store. A sink may enqueue an event but must
    /// never read the store synchronously: commits are published in lock order.
    pub fn with_changes(mut self, sink: impl Fn(LibraryChange) + Send + Sync + 'static) -> Self {
        self.notify = Some(Arc::new(sink));
        self
    }

    pub fn ping(&self) -> DbResult<()> {
        self.with(|connection| {
            connection.query_row("SELECT 1", [], |_| Ok(()))?;
            Ok(())
        })
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only.load(Ordering::Acquire)
    }

    /// Whether a newer NotaBene wrote this library. It opens read-only.
    pub fn is_newer(&self) -> DbResult<bool> {
        self.with(|connection| Ok(migrations::version_of(connection)? > migrations::SCHEMA_VERSION))
    }

    pub fn ensure_writable(&self) -> DbResult<()> {
        if self.is_read_only() {
            Err(DbError::ReadOnly)
        } else {
            Ok(())
        }
    }

    /// Permanently downgrade this process to read-only if its cross-machine
    /// lock is replaced. Going writable again requires reopening the database,
    /// which is deliberately left to a relaunch rather than attempted under
    /// autosave.
    pub fn make_read_only(&self) -> DbResult<()> {
        self.read_only.store(true, Ordering::Release);
        let guard = self.connection.lock().expect("store mutex poisoned");
        guard.pragma_update(None, "query_only", true)?;
        Ok(())
    }

    /// `PRAGMA integrity_check` — the full one, which walks every page. Returns
    /// an empty vector when the database is sound; SQLite reports the single
    /// row `ok` in that case, which is not a problem to show anybody.
    ///
    /// Deliberately *not* fatal anywhere it is called. A damaged database the
    /// user can still open is a database they can still export their notes out
    /// of, and refusing to start would take that away at the worst moment.
    ///
    /// Reads every page, so it has a connection of its own: the editor's must
    /// stay free to open and save notes meanwhile.
    pub fn integrity_problems(&self, quick: bool) -> DbResult<Vec<String>> {
        semantic::with_reader(self, |connection| {
            let pragma = if quick {
                "PRAGMA quick_check"
            } else {
                "PRAGMA integrity_check"
            };
            let mut statement = connection.prepare(pragma)?;
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows.into_iter().filter(|row| row != "ok").collect())
        })
    }

    /// Run `body` with the connection held. Panics only if a previous holder
    /// panicked mid-transaction, which is not a state worth continuing from.
    fn with<T>(&self, body: impl FnOnce(&Connection) -> DbResult<T>) -> DbResult<T> {
        let guard = self.connection.lock().expect("store mutex poisoned");
        normalize_read_only(body(&guard))
    }

    /// Stage cursor changes alongside the SQL write. Frames share immutable
    /// pre-images, so a failed transaction can discard the staged cursors.
    fn tracked<T>(
        &self,
        domain: LibraryChange,
        body: impl FnOnce(
            &rusqlite::Transaction<'_>,
            &mut notabene_core::note::undo::UndoHistory,
        ) -> DbResult<T>,
    ) -> DbResult<T> {
        let mut history = self.history.lock().expect("history mutex poisoned");
        let mut next = history.clone();
        let result = self.write(domain, |tx| body(tx, &mut next))?;
        *history = next;
        Ok(result)
    }

    /// Run `body` inside a transaction, rolling back on error.
    fn write<T>(
        &self,
        domain: LibraryChange,
        body: impl FnOnce(&rusqlite::Transaction<'_>) -> DbResult<T>,
    ) -> DbResult<T> {
        self.ensure_writable()?;
        let mut guard = self.connection.lock().expect("store mutex poisoned");
        self.ensure_writable()?;
        normalize_read_only((|| {
            let before = guard.total_changes();
            let transaction = guard.transaction()?;
            let value = body(&transaction)?;
            transaction.commit()?;
            if guard.total_changes() != before {
                if let Some(notify) = &self.notify {
                    notify(domain);
                }
            }
            Ok(value)
        })())
    }
}

fn normalize_read_only<T>(result: DbResult<T>) -> DbResult<T> {
    match result {
        Err(DbError::Sqlite(error))
            if error.sqlite_error_code() == Some(rusqlite::ErrorCode::ReadOnly) =>
        {
            Err(DbError::ReadOnly)
        }
        other => other,
    }
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCounts {
    pub courses: i64,
    pub notes: i64,
    pub trashed_notes: i64,
    pub attachments: i64,
    pub snapshots: i64,
    pub tags: i64,
}

pub fn counts(store: &Store) -> DbResult<StorageCounts> {
    store.with(|connection| {
        let one = |sql: &str| -> DbResult<i64> {
            Ok(connection.query_row(sql, [], |row| row.get::<_, i64>(0))?)
        };
        Ok(StorageCounts {
            courses: one("SELECT count(*) FROM courses")?,
            notes: one("SELECT count(*) FROM notes WHERE trashed_at IS NULL")?,
            trashed_notes: one("SELECT count(*) FROM notes WHERE trashed_at IS NOT NULL")?,
            attachments: one("SELECT count(*) FROM attachments")?,
            snapshots: one("SELECT count(*) FROM snapshots")?,
            tags: one("SELECT count(*) FROM tags")?,
        })
    })
}

#[cfg(test)]
mod bindings;
