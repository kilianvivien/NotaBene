//! A folder of Markdown files — the reference reader, and the base of
//! Obsidian (`folderSource.ts` before 1.8).
//!
//! The two differ only in how forgiving they are about where a picture or a
//! note lives. A plain folder means what it says: a relative path, or a path
//! from the folder's root. Obsidian also finds `![[figure.png]]` and
//! `[[Week 4]]` by name anywhere in the vault, preferring the shallowest
//! match — which is what Obsidian itself does, so a vault imports the way it
//! looked.
//!
//! No I/O: the caller lists the files and hands over each note's text through
//! `FolderReader`, so the desktop build reads in Rust (`folder_import.rs`)
//! and the in-memory adapter reads from its tree.

use std::cmp::Ordering;
use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::note::{convert_markdown_note, ConvertInput, Flavour, Resolvers, SourceTag};
use super::paths::{
    basename, depth, dirname, is_image_path, is_markdown_path, join_path, strip_extension,
};
use super::{Compare, Skip, Warning};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderFile {
    pub path: String,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub modified_at: Option<String>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderAttachment {
    pub key: String,
    /// The picture's path in the folder, which is also its identity: an image
    /// forty notes use is stored once.
    pub path: String,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNote {
    pub source_key: String,
    pub display_path: String,
    pub title: String,
    pub markdown: String,
    pub folders: Vec<String>,
    pub tags: Vec<SourceTag>,
    pub aliases: Vec<String>,
    pub created_candidates: Vec<String>,
    pub updated_candidates: Vec<String>,
    pub file_created_at: Option<String>,
    pub file_updated_at: Option<String>,
    pub attachments: Vec<FolderAttachment>,
    pub warnings: Vec<Warning>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FolderScan {
    pub notes: Vec<FolderNote>,
    pub skipped: Vec<Skip>,
    pub warnings: Vec<Warning>,
}

/// What the caller does that the core cannot: read, report, and stop.
pub trait FolderReader {
    /// The text of a note, byte order mark already dropped.
    fn text(&mut self, path: &str) -> Result<String, String>;
    /// `Err` stops the scan — a cancel.
    fn progress(&mut self, done: usize, total: usize) -> Result<(), String>;
    /// `new URL(value).hostname`.
    fn host(&mut self, url: &str) -> Option<String>;
}

/// Shallowest first, then by `compare` — the order Obsidian resolves an
/// ambiguous name in.
pub fn by_depth(compare: Compare<'_>, a: &str, b: &str) -> Ordering {
    depth(a).cmp(&depth(b)).then_with(|| compare(a, b))
}

fn index_by_name(
    paths: &[&str],
    compare: Compare<'_>,
    key: impl Fn(&str) -> String,
) -> HashMap<String, Vec<String>> {
    let mut sorted = paths.to_vec();
    sorted.sort_by(|a, b| by_depth(compare, a, b));
    let mut index: HashMap<String, Vec<String>> = HashMap::new();
    for path in sorted {
        index
            .entry(key(path).to_lowercase())
            .or_default()
            .push(path.to_owned());
    }
    index
}

fn is_excalidraw(path: &str) -> bool {
    let suffix = ".excalidraw.md";
    path.len() >= suffix.len()
        && path.is_char_boundary(path.len() - suffix.len())
        && path[path.len() - suffix.len()..].eq_ignore_ascii_case(suffix)
}

struct Indexes {
    obsidian: bool,
    note_paths: HashMap<String, String>,
    image_paths: HashMap<String, String>,
    notes_by_name: HashMap<String, Vec<String>>,
    images_by_name: HashMap<String, Vec<String>>,
}

struct NoteResolvers<'a, 'r> {
    indexes: &'a Indexes,
    from: &'a str,
    reader: &'r mut dyn FolderReader,
}

impl NoteResolvers<'_, '_> {
    /// A reference as written, to a path we were given — or nothing.
    fn locate(
        &self,
        href: &str,
        exact: &HashMap<String, String>,
        names: &HashMap<String, Vec<String>>,
        name_of: impl Fn(&str) -> String,
    ) -> Option<String> {
        let candidates = [
            join_path(dirname(self.from), href),
            join_path("", href.trim_start_matches('/')),
        ];
        for candidate in candidates.into_iter().flatten() {
            if let Some(found) = exact.get(&candidate.to_lowercase()) {
                return Some(found.clone());
            }
        }
        if self.indexes.obsidian {
            return names.get(&name_of(href).to_lowercase())?.first().cloned();
        }
        None
    }
}

impl Resolvers for NoteResolvers<'_, '_> {
    fn attachment(&mut self, href: &str) -> Option<String> {
        let indexes = self.indexes;
        self.locate(
            href,
            &indexes.image_paths,
            &indexes.images_by_name,
            |path| basename(path).to_owned(),
        )
    }

    fn note_link(&mut self, href: &str) -> Option<String> {
        let with_extension = if is_markdown_path(href) {
            href.to_owned()
        } else {
            format!("{href}.md")
        };
        let indexes = self.indexes;
        self.locate(
            &with_extension,
            &indexes.note_paths,
            &indexes.notes_by_name,
            |path| strip_extension(basename(path)).to_owned(),
        )
    }

    fn host(&mut self, url: &str) -> Option<String> {
        self.reader.host(url)
    }
}

/// Every file reported in one progress step.
const PROGRESS_EVERY: usize = 100;

/// Read `files` (the folder's manifest) into notes. The caller adds what its
/// own walk skipped and whether it was truncated.
pub fn read_folder(
    flavour: Flavour,
    files: &[FolderFile],
    compare: Compare<'_>,
    reader: &mut dyn FolderReader,
) -> Result<FolderScan, String> {
    let mut skipped: Vec<Skip> = Vec::new();
    let mut notes: Vec<&FolderFile> = Vec::new();
    let mut images: Vec<&str> = Vec::new();
    for file in files {
        // The Excalidraw plugin stores drawings as Markdown wrapped around a
        // JSON blob. Imported as text it is a wall of noise, not a drawing.
        if is_excalidraw(&file.path) {
            skipped.push(Skip::new(&file.path, "excalidraw"));
        } else if is_markdown_path(&file.path) {
            notes.push(file);
        } else if is_image_path(&file.path) {
            images.push(&file.path);
        } else {
            skipped.push(Skip::new(&file.path, "notMarkdown"));
        }
    }

    let note_list: Vec<&str> = notes.iter().map(|file| file.path.as_str()).collect();
    let exact = |paths: &[&str]| -> HashMap<String, String> {
        paths
            .iter()
            .map(|path| (path.to_lowercase(), (*path).to_owned()))
            .collect()
    };
    let indexes = Indexes {
        obsidian: flavour == Flavour::Obsidian,
        note_paths: exact(&note_list),
        image_paths: exact(&images),
        notes_by_name: index_by_name(&note_list, compare, |path| {
            strip_extension(basename(path)).to_owned()
        }),
        images_by_name: index_by_name(&images, compare, |path| basename(path).to_owned()),
    };

    let mut out: Vec<FolderNote> = Vec::with_capacity(notes.len());
    let total = notes.len();
    for (index, file) in notes.iter().enumerate() {
        if index % PROGRESS_EVERY == 0 {
            reader.progress(index, total)?;
        }
        let path = file.path.as_str();
        let text = reader.text(path)?;
        let mut resolvers = NoteResolvers {
            indexes: &indexes,
            from: path,
            reader: &mut *reader,
        };
        let converted = convert_markdown_note(
            ConvertInput {
                text: &text,
                flavour,
                title: strip_extension(basename(path)),
            },
            &mut resolvers,
        );
        out.push(FolderNote {
            source_key: path.to_owned(),
            display_path: path.to_owned(),
            title: converted.title,
            markdown: converted.markdown,
            folders: dirname(path)
                .split('/')
                .filter(|part| !part.is_empty())
                .map(str::to_owned)
                .collect(),
            tags: converted.tags,
            aliases: converted.aliases,
            created_candidates: converted.created_candidates,
            updated_candidates: converted.updated_candidates,
            file_created_at: file.created_at.clone(),
            file_updated_at: file.modified_at.clone(),
            attachments: converted
                .attachments
                .into_iter()
                .map(|attachment| FolderAttachment {
                    key: attachment.key,
                    path: attachment.reference,
                })
                .collect(),
            warnings: converted.warnings,
        });
    }
    reader.progress(total, total)?;

    Ok(FolderScan {
        notes: out,
        skipped,
        warnings: Vec::new(),
    })
}
