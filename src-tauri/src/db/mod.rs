//! Desktop library location and Tauri paths. SQLite lives in notabene-store.

pub mod location;
#[cfg(test)]
mod source_benchmark;
#[cfg(test)]
mod year_benchmark;

pub use notabene_store::db::{
    assets, collections, graph, journal, model, notes, organization, pdf_index, related, runs, tasks,
    vocabulary, DbError, DbResult, Store,
};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub mod transfer {
    pub use notabene_store::db::transfer::{import_library, relocate_library};

    #[test]
    fn backup_uses_the_desktop_version() {
        let directory = tempfile::tempdir().unwrap();
        let store =
            super::Store::open(&directory.path().join("test.sqlite3"), Default::default()).unwrap();
        store.ping().unwrap();
        assert_eq!(
            export_library(&store).unwrap().app_version,
            env!("CARGO_PKG_VERSION")
        );
    }

    // Backups identify the desktop release, independent of the store crate.
    pub fn export_library(store: &super::Store) -> super::DbResult<super::model::Library> {
        notabene_store::db::transfer::export_library(store, env!("CARGO_PKG_VERSION"))
    }
}

/// The backup folder NotaBene manages itself. Scheduled backups land here
/// unless the user has picked a folder of their own, so a fresh install is
/// protected before anyone opens Settings.
pub fn backups_path(app: &AppHandle) -> DbResult<PathBuf> {
    Ok(data_dir(app)?.join("backups"))
}

pub fn data_dir(app: &AppHandle) -> DbResult<PathBuf> {
    app.path()
        .app_data_dir()
        .map_err(|err| DbError::Other(err.to_string()))
}
