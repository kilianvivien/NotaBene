//! `notabene-core`: NotaBene's shared rules (plan §7).
//!
//! Pure functions and the document model, with no Tauri and no I/O. Built
//! natively into the app and to WASM (`core-wasm`) for the webview, the dev
//! shell and Vitest, so a rule that both sides need is written once.

pub mod doc;
pub mod doc_text;
pub mod export;
pub mod fold;
pub mod ics;
pub mod js;
pub mod markdown;
pub mod mentions;
pub mod related;
pub mod search;
pub mod sources;
pub mod transcript;
pub mod unicode;
mod unicode_tables;
pub mod vocabulary;

pub mod agent;
pub mod annotations;
pub mod attachments;
pub mod library;
pub mod organization;
pub mod task;

pub mod backup;
pub mod command;
pub mod note;
pub mod review;

// Absence preserves a property. A JSON null explicitly clears it.
fn present<'de, D: serde::Deserializer<'de>, T: serde::Deserialize<'de>>(
    d: D,
) -> Result<Option<Option<T>>, D::Error> {
    <Option<T> as serde::Deserialize>::deserialize(d).map(Some)
}
