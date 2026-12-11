//! The app's half of `notabene-docparse`: the wire protocol both ends share,
//! and the supervisor that runs the helper and survives it.
//!
//! The app depends on this crate and on nothing that parses a document. The
//! parsers (AnyDoc, pdf-inspector) are linked into the helper binary only.

pub mod protocol;
pub mod supervisor;

pub use protocol::{ImportedDocument, OcrPageText, PageText, Request, Response};
pub use supervisor::{run, run_pages, Helper, Limits, Slot};
