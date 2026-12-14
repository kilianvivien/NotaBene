//! Importing another app's notes (plan §7 item 2): the readers' shared
//! conversion, the folder reader and the planner that decides what an
//! import will do. Pure: the desktop build reads files in
//! `src-tauri/src/folder_import.rs`, and the command layer in TypeScript
//! still writes every note.

pub mod folder;
pub mod frontmatter;
pub mod note;
pub mod paths;
pub mod plan;

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

/// How two paths or names sort. The webview passes `localeCompare`; native
/// callers use `collate`.
pub type Compare<'a> = &'a dyn Fn(&str, &str) -> Ordering;

/// A stand-in for `localeCompare` where no collator is at hand: accents and
/// case set aside first, as the root collation does, then exact text.
pub fn collate(a: &str, b: &str) -> Ordering {
    crate::fold::search_fold(a)
        .cmp(&crate::fold::search_fold(b))
        .then_with(|| a.to_lowercase().cmp(&b.to_lowercase()))
        .then_with(|| a.cmp(b))
}

/// `new URL(value).hostname`, for a native caller; the webview passes the
/// browser's own.
#[cfg(feature = "whatwg-url")]
pub fn url_host(value: &str) -> Option<String> {
    url::Url::parse(value).ok()?.host_str().map(str::to_owned)
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Warning {
    pub code: String,
    pub count: usize,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skip {
    pub path: String,
    /// A code for `importSource.skip.<reason>`.
    pub reason: String,
}

impl Skip {
    pub fn new(path: &str, reason: &str) -> Self {
        Self {
            path: path.to_owned(),
            reason: reason.to_owned(),
        }
    }
}

/// Add to a code's count, keeping one entry per code.
pub fn warn(warnings: &mut Vec<Warning>, code: &str, count: usize) {
    if count == 0 {
        return;
    }
    match warnings.iter_mut().find(|warning| warning.code == code) {
        Some(existing) => existing.count += count,
        None => warnings.push(Warning {
            code: code.to_owned(),
            count,
        }),
    }
}
