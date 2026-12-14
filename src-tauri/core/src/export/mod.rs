//! Exports: a selection of notes as the files a student takes away.
//!
//! Pure, like the rest of the core: the notes, courses, tags and an
//! [`AssetStore`] come in, a list of [`ExportFile`]s goes out, and packaging
//! them into one file (a zip when there is more than one) and writing it is
//! the caller's. The app reads the notes and assets where they already are;
//! the webview's memory adapter calls the same code through WASM.
//!
//! Every rule here was `src/lib/commands/exportCommands.ts` and
//! `src/lib/export/` first, and the TypeScript tests are the golden fixtures.

pub mod anki;
pub mod docx;
pub mod html;
pub mod markdown;
pub mod zip;

use serde::Deserialize;
use unicode_normalization::UnicodeNormalization;

use crate::doc::{DocNode, NoteDoc};
use crate::unicode::{is_diacritic, is_mention_word};

/// A note as an export needs it.
#[derive(Debug, Clone)]
pub struct ExportNote {
    pub id: String,
    pub title: String,
    pub course_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    pub doc: NoteDoc,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExportCourse {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExportTag {
    pub id: String,
    pub namespace: Option<String>,
    pub name: String,
}

/// Where an export's pictures come from.
pub trait AssetStore {
    /// The asset's type, if it exists. An asset that does not is left out,
    /// as the webview's export left out one `assets.get` did not find.
    fn mime(&self, id: &str) -> Option<String>;
    fn read(&self, id: &str) -> Result<Vec<u8>, String>;
}

/// One file of an export, before packaging.
#[derive(Debug, PartialEq)]
pub enum FileContents {
    Bytes(Vec<u8>),
    /// An asset copied as it is: the caller streams it from its store.
    Asset(String),
}

#[derive(Debug, PartialEq)]
pub struct ExportFile {
    pub path: String,
    pub contents: FileContents,
}

/// Files in insertion order, a repeated path replacing the earlier file in
/// its place — a JavaScript `Map`'s `set`, which the export was built on.
#[derive(Debug, Default)]
pub struct ExportFiles(Vec<ExportFile>);

impl ExportFiles {
    pub fn set(&mut self, path: String, contents: FileContents) {
        match self.0.iter_mut().find(|file| file.path == path) {
            Some(file) => file.contents = contents,
            None => self.0.push(ExportFile { path, contents }),
        }
    }

    pub fn into_vec(self) -> Vec<ExportFile> {
        self.0
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// `combined`: one file for the selection. `separate`: one per note, under
/// its course's folder.
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    Combined,
    Separate,
}

/// A file name from a title: accents dropped, anything but letters and
/// digits a hyphen, lower case. `fallback` when nothing is left.
pub fn slug(value: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for character in value.nfkd().filter(|&c| !is_diacritic(c)) {
        if is_mention_word(character) && character != '_' {
            if gap && !out.is_empty() {
                out.push('-');
            }
            gap = false;
            out.push(character);
        } else {
            gap = true;
        }
    }
    // `/^-|-$/`: a leading run was never written and a trailing one is
    // still pending in `gap`, so neither reaches the slug.
    let lowered = out.to_lowercase();
    if lowered.is_empty() {
        // An imported ID used as a fallback must still be a single path component.
        let safe = fallback.replace(
            |character: char| character.is_control() || r#"/\:<>"|?*"#.contains(character),
            "-",
        );
        if safe.is_empty() || safe == "." || safe == ".." {
            "untitled".to_owned()
        } else {
            safe
        }
    } else {
        lowered
    }
}

/// The extension an asset is written with.
pub fn extension_for(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/gif" => "gif",
        "image/svg+xml" => "svg",
        "image/webp" => "webp",
        "application/pdf" => "pdf",
        other if other.starts_with("image/") => "jpg",
        _ => "bin",
    }
}

/// Every image's asset id, in document order, once.
pub fn image_asset_ids<'n>(notes: impl IntoIterator<Item = &'n NoteDoc>) -> Vec<String> {
    fn walk(nodes: &[DocNode], out: &mut Vec<String>) {
        for node in nodes {
            if node.kind == "image" {
                if let Some(id) = node
                    .attrs
                    .as_ref()
                    .and_then(|attrs| attrs.get("assetId"))
                    .and_then(|value| value.as_str())
                {
                    if !out.iter().any(|known| known == id) {
                        out.push(id.to_owned());
                    }
                }
            }
            walk(node.content.as_deref().unwrap_or_default(), out);
        }
    }
    let mut out = Vec::new();
    for doc in notes {
        walk(&doc.content, &mut out);
    }
    out
}

/// Standard base64 with padding, as a data URL carries it.
pub fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let triple = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for index in 0..4 {
            if index <= chunk.len() {
                out.push(ALPHABET[(triple >> (18 - 6 * index) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The folder a separate export puts a note in, and its file name.
pub fn note_path(note: &ExportNote, courses: &[ExportCourse], extension: &str) -> String {
    let folder = courses
        .iter()
        .find(|course| Some(&course.id) == note.course_id.as_ref())
        .map_or_else(
            || "inbox".to_owned(),
            |course| slug(&course.name, &course.id),
        );
    format!("{folder}/{}.{extension}", slug(&note.title, &note.id))
}

/// What a single file of the selection is called before an extension.
pub fn base_name(notes: &[ExportNote]) -> String {
    match notes {
        [only] => slug(&only.title, &only.id),
        _ => "notes".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_as_the_webview_did() {
        assert_eq!(
            slug("Électricité & Magnétisme — cours 4", "x"),
            "electricite-magnetisme-cours-4"
        );
        assert_eq!(slug("  --Week__4--  ", "x"), "week-4");
        assert_eq!(slug("!!!", "fallback"), "fallback");
        assert_eq!(slug("!!!", "../outside"), "..-outside");
        assert_eq!(slug("!!!", ".."), "untitled");
        assert_eq!(slug("ﬁnal Ⅳ", "x"), "final-iv");
    }

    #[test]
    fn encodes_base64_with_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(&[0xff, 0xfe, 0xfd, 0x00]), "//79AA==");
    }

    #[test]
    fn a_repeated_path_replaces_in_place() {
        let mut files = ExportFiles::default();
        files.set("a".into(), FileContents::Bytes(b"1".to_vec()));
        files.set("b".into(), FileContents::Bytes(b"2".to_vec()));
        files.set("a".into(), FileContents::Bytes(b"3".to_vec()));
        let files = files.into_vec();
        assert_eq!(
            files[0],
            ExportFile {
                path: "a".into(),
                contents: FileContents::Bytes(b"3".to_vec())
            }
        );
        assert_eq!(files.len(), 2);
    }
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Markdown,
    Html,
    Docx,
}

impl Format {
    fn extension(self) -> &'static str {
        match self {
            Self::Markdown => "md",
            Self::Html => "html",
            Self::Docx => "docx",
        }
    }
}

/// What `exportNotesCommand` passes down: everything but the notes.
#[cfg_attr(feature = "bindings", derive(ts_rs::TS), ts(optional_fields))]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub format: Format,
    pub layout: Layout,
    #[serde(default)]
    pub include_toc: bool,
    #[serde(default)]
    pub language: Option<String>,
    /// HTML only: KaTeX's markup for each expression, from the webview.
    #[serde(default)]
    #[cfg_attr(feature = "bindings", ts(optional, as = "Option<_>"))]
    pub math: html::MathMarkup,
    /// Word only: the manuscript layout, when the student asked for one.
    #[serde(default)]
    pub manuscript: Option<docx::Manuscript>,
    /// Word only: when the document was made, as `toISOString` writes it.
    #[serde(default)]
    pub now: Option<String>,
}

/// A note as the webview sends one: the library's own shape.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportNoteInput {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub course_id: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    pub doc: serde_json::Value,
}

impl ExportNoteInput {
    pub fn into_note(self) -> Result<ExportNote, String> {
        let doc = NoteDoc::from_value(self.doc).map_err(|error| error.to_string())?;
        Ok(ExportNote {
            id: self.id,
            title: self.title,
            course_id: self.course_id,
            tag_ids: self.tag_ids,
            created_at: self.created_at,
            updated_at: self.updated_at,
            doc,
        })
    }
}

/// The selection's files, before packaging.
pub fn export_notes(
    options: &ExportOptions,
    notes: &[ExportNote],
    courses: &[ExportCourse],
    tags: &[ExportTag],
    assets: &dyn AssetStore,
) -> Result<ExportFiles, String> {
    match options.format {
        Format::Markdown => Ok(markdown::export_markdown(
            notes,
            courses,
            tags,
            assets,
            options.layout,
        )),
        Format::Html => html::export_html(
            notes,
            courses,
            assets,
            &options.math,
            options.layout,
            options.include_toc,
            options.language.as_deref(),
        ),
        Format::Docx => {
            let docx_options = docx::DocxOptions {
                include_toc: options.include_toc,
                language: options.language.as_deref(),
                manuscript: options.manuscript.as_ref(),
                now: options.now.as_deref().unwrap_or("1970-01-01T00:00:00.000Z"),
            };
            let mut files = ExportFiles::default();
            match options.layout {
                Layout::Combined => files.set(
                    format!("{}.docx", base_name(notes)),
                    FileContents::Bytes(docx::notes_to_docx(notes, assets, &docx_options)?),
                ),
                Layout::Separate => {
                    for note in notes {
                        files.set(
                            note_path(note, courses, "docx"),
                            FileContents::Bytes(docx::notes_to_docx(
                                std::slice::from_ref(note),
                                assets,
                                &docx_options,
                            )?),
                        );
                    }
                }
            }
            Ok(files)
        }
    }
}

/// The name the save panel suggests: the one file's, or a zip of them.
pub fn suggested_name(files: &[ExportFile], notes: &[ExportNote]) -> String {
    match files {
        [only] => only.path.clone(),
        [] => base_name(notes),
        _ => format!("{}.zip", base_name(notes)),
    }
}

/// The save-panel name without rendering the selection or reading image bytes.
pub fn planned_name(
    options: &ExportOptions,
    notes: &[ExportNote],
    courses: &[ExportCourse],
    assets: &dyn AssetStore,
) -> String {
    let base = base_name(notes);
    let auxiliary_files = options.format == Format::Markdown
        && (notes.iter().any(|note| {
            note.doc
                .content
                .iter()
                .any(|node| markdown::drawing_svg(node).is_some())
        }) || image_asset_ids(notes.iter().map(|note| &note.doc))
            .iter()
            .any(|id| assets.mime(id).is_some()));
    if auxiliary_files {
        return format!("{base}.zip");
    }
    let extension = options.format.extension();
    match (options.layout, notes.split_first()) {
        (Layout::Combined, _) => format!("{base}.{extension}"),
        (Layout::Separate, Some((first, rest))) => {
            let path = note_path(first, courses, extension);
            if rest
                .iter()
                .any(|note| note_path(note, courses, extension) != path)
            {
                format!("{base}.zip")
            } else {
                path
            }
        }
        (Layout::Separate, None) => base,
    }
}
