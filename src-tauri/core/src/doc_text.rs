//! Document → text projections, moved from `src/lib/notes/docText.ts`.
//!
//! `flatten_doc` is what FTS5 indexes, what list snippets show and what the
//! word count reports, so it is derived the same way everywhere — now by one
//! implementation for the webview (WASM) and the app (native).

use crate::doc::{kinds, DocNode, NoteDoc};
use crate::unicode::{is_js_whitespace, js_trim, utf16_len};

/// Block types that force a line break when flattened.
const BLOCK_TYPES: &[&str] = &[
    "paragraph",
    "heading",
    "blockquote",
    "listItem",
    "taskItem",
    "codeBlock",
    "callout",
    "toggle",
    "tableRow",
    "horizontalRule",
];

fn walk(node: &DocNode, out: &mut String) {
    if let Some(text) = &node.text {
        out.push_str(text);
    }
    match node.kind.as_str() {
        // Math and drawings carry their content in attrs, not children; a
        // LaTeX formula is very much something a student searches for.
        kinds::MATH | kinds::MATH_BLOCK => {
            if let Some(latex) = node.attr_str("latex") {
                out.push_str(latex);
            }
        }
        // An inline task chip is text on the page, so it is text in the index.
        kinds::TASK_REF => {
            if let Some(label) = node.attr_str("label").filter(|l| !l.is_empty()) {
                out.push_str(label);
            }
        }
        kinds::FOOTNOTE => {
            if let Some(note) = node.attr_str("note").filter(|n| !n.is_empty()) {
                out.push(' ');
                out.push_str(note);
                out.push(' ');
            }
        }
        kinds::IMAGE => {
            if let Some(caption) = node.attr_str("caption") {
                out.push_str(caption);
            } else if let Some(alt) = node.attr_str("alt") {
                out.push_str(alt);
            }
        }
        // A mind map's labels are the lecture's concepts. The rendered SVG is
        // not indexed: it would put a wall of path data into FTS5.
        kinds::MIND_MAP => {
            if let Some(map) = node.mind_map() {
                for label in map.labels() {
                    out.push_str(label);
                    out.push(' ');
                }
            }
        }
        _ => {}
    }
    for child in node.children() {
        walk(child, out);
    }
    if BLOCK_TYPES.contains(&node.kind.as_str()) {
        out.push('\n');
    }
}

/// `.replace(/\n{3,}/g, '\n\n').trim()`.
fn tidy(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut newlines = 0;
    for character in raw.chars() {
        if character == '\n' {
            newlines += 1;
            if newlines <= 2 {
                out.push('\n');
            }
        } else {
            newlines = 0;
            out.push(character);
        }
    }
    js_trim(&out).to_owned()
}

fn flatten_nodes<'a>(nodes: impl IntoIterator<Item = &'a DocNode>) -> String {
    let mut raw = String::new();
    for node in nodes {
        walk(node, &mut raw);
    }
    tidy(&raw)
}

/// Flatten a note document to searchable, snippet-able text.
pub fn flatten_doc(doc: &NoteDoc) -> String {
    flatten_nodes(&doc.content)
}

/// Which `has:` search filter a node type answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocFeature {
    Image,
    Drawing,
    Table,
}

impl DocFeature {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "image" => Some(Self::Image),
            "drawing" => Some(Self::Drawing),
            "table" => Some(Self::Table),
            _ => None,
        }
    }

    fn matches(self, kind: &str) -> bool {
        match self {
            Self::Image => kind == kinds::IMAGE,
            Self::Drawing => kind == kinds::DRAWING || kind == kinds::EXCALIDRAW,
            Self::Table => kind == kinds::TABLE,
        }
    }
}

/// Backs the `has:image` / `has:drawing` / `has:table` search filters.
pub fn doc_has_feature(doc: &NoteDoc, feature: DocFeature) -> bool {
    let mut stack: Vec<&DocNode> = doc.content.iter().collect();
    while let Some(node) = stack.pop() {
        if feature.matches(&node.kind) {
            return true;
        }
        stack.extend(node.children());
    }
    false
}

/// The longest prefix of `value` that is at most `units` UTF-16 code units,
/// never splitting a character (JavaScript's `slice` would split a pair).
fn utf16_prefix(value: &str, units: usize) -> &str {
    let mut used = 0;
    for (byte, character) in value.char_indices() {
        used += character.len_utf16();
        if used > units {
            return &value[..byte];
        }
    }
    value
}

const TITLE_UTF16_UNITS: usize = 120;

/// A title from the first heading or paragraph with text in it. Students
/// rarely stop to name a note mid-lecture.
pub fn derive_title(doc: &NoteDoc, fallback: &str) -> String {
    for node in &doc.content {
        let text = flatten_nodes(std::iter::once(node));
        if !text.is_empty() {
            let first = text.split('\n').next().unwrap_or(&text);
            return utf16_prefix(first, TITLE_UTF16_UNITS).to_owned();
        }
    }
    fallback.to_owned()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DocStats {
    pub words: usize,
    /// JavaScript's `length` of the flattened text: UTF-16 code units.
    pub characters: usize,
    /// Minutes, at the ~200 wpm most reading-time estimators assume.
    pub reading_minutes: usize,
}

/// `text.split(/\s+/).filter(Boolean).length`.
pub fn word_count(text: &str) -> usize {
    text.split(is_js_whitespace)
        .filter(|w| !w.is_empty())
        .count()
}

pub fn doc_stats(doc: &NoteDoc) -> DocStats {
    let text = flatten_doc(doc);
    let words = word_count(&text);
    // `Math.round(words / 200)`: halves round up.
    let rounded = (words + 100) / 200;
    DocStats {
        words,
        characters: utf16_len(&text),
        reading_minutes: rounded.max(1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(json: &str) -> NoteDoc {
        NoteDoc::from_json(json).unwrap()
    }

    #[test]
    fn flattens_blocks_and_attribute_text() {
        let note = doc(r#"{"type":"doc","content":[
            {"type":"heading","content":[{"type":"text","text":"Title"}]},
            {"type":"paragraph"},{"type":"paragraph"},{"type":"paragraph"},
            {"type":"paragraph","content":[{"type":"text","text":"E = "},{"type":"math","attrs":{"latex":"mc^2"}},
              {"type":"footnote","attrs":{"note":"see p. 4"}},{"type":"taskRef","attrs":{"label":"PS 3"}}]},
            {"type":"image","attrs":{"alt":"alt","caption":"cap"}},
            {"type":"mindMap","attrs":{"data":{"nodes":[{"label":"Root"},{"label":"Leaf"}]},"svg":"<svg/>"}}
        ]}"#);
        assert_eq!(
            flatten_doc(&note),
            "Title\n\nE = mc^2 see p. 4 PS 3\ncapRoot Leaf"
        );
    }

    #[test]
    fn derives_titles_and_stats() {
        let note = doc(
            r#"{"type":"doc","content":[{"type":"paragraph"},{"type":"paragraph","content":[{"type":"text","text":"  First line  "}]}]}"#,
        );
        assert_eq!(derive_title(&note, "Untitled"), "First line");
        assert_eq!(
            derive_title(&doc(r#"{"type":"doc"}"#), "Untitled"),
            "Untitled"
        );
        let long = "😀".repeat(70);
        let note = doc(&format!(
            r#"{{"type":"doc","content":[{{"type":"paragraph","content":[{{"type":"text","text":"{long}"}}]}}]}}"#
        ));
        assert_eq!(utf16_len(&derive_title(&note, "")), 120);
        let stats = doc_stats(&doc(
            r#"{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"one  two three"}]}]}"#,
        ));
        assert_eq!(
            stats,
            DocStats {
                words: 3,
                characters: 14,
                reading_minutes: 1
            }
        );
    }

    #[test]
    fn finds_features() {
        let note = doc(
            r#"{"type":"doc","content":[{"type":"blockquote","content":[{"type":"excalidraw"}]}]}"#,
        );
        assert!(doc_has_feature(&note, DocFeature::Drawing));
        assert!(!doc_has_feature(&note, DocFeature::Table));
    }
}
