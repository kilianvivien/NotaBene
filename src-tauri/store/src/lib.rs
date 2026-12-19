//! Native SQLite persistence for NotaBene. No Tauri runtime or webview required.
//! The caller owns library selection, cross-machine locking and file grants.

pub mod db;
