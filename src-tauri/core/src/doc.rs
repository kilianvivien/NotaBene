//! The document model, in serde, mirroring `DocNodeSchema` and `NoteDocSchema`
//! in `src/lib/schema/schema.ts`.
//!
//! **Zod stays authoritative** (plan §7 item 0). The model is structural, as
//! the Zod one is: a node is a type, attributes, children, marks and text, and
//! the vocabulary of node types belongs to the editor. Parsing here accepts
//! exactly what Zod accepts and produces what Zod produces — unknown keys
//! dropped, nothing defaulted except a document's `content` — and the contract
//! test (`src/lib/core/contract.test.ts`) feeds the same fixtures through both
//! and fails on any difference.
//!
//! What the rules moved into this crate need to read from a node (anchors, a
//! wiki link's title and label, a mind map's tree and SVG, a drawing's SVG) is
//! read through the typed views at the end, which are as forgiving as the
//! TypeScript readers they replace: a malformed attribute reads as absent.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub type Attrs = Map<String, Value>;

/// The deepest JSON a document may be: `LIBRARY_BOUNDS.depth` in
/// `schema/bounds.ts`, the most any boundary in the app accepts. Checked
/// before parsing, so the parser's recursion is bounded by it.
pub const MAX_JSON_DEPTH: usize = 500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct Mark {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "Record<string, unknown>"))]
    pub attrs: Option<Attrs>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct DocNode {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "Record<string, unknown>"))]
    pub attrs: Option<Attrs>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<Vec<DocNode>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marks: Option<Vec<Mark>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// A note's document. Always `type: "doc"`; serialised with it.
#[derive(Debug, Clone, PartialEq, Default)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct NoteDoc {
    #[cfg_attr(test, ts(optional, type = "Record<string, unknown>"))]
    pub attrs: Option<Attrs>,
    pub content: Vec<DocNode>,
}

impl Serialize for NoteDoc {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("type", "doc")?;
        if let Some(attrs) = &self.attrs {
            map.serialize_entry("attrs", attrs)?;
        }
        map.serialize_entry("content", &self.content)?;
        map.end()
    }
}

/// Why a value is not a document, with where: `content.3.marks.0.type`, the
/// path Zod would name.
#[derive(Debug, Clone, PartialEq)]
pub struct ContractError {
    pub path: Vec<String>,
    pub message: String,
}

impl std::fmt::Display for ContractError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.path.is_empty() {
            write!(f, "{}", self.message)
        } else {
            write!(f, "{}: {}", self.path.join("."), self.message)
        }
    }
}

impl std::error::Error for ContractError {}

/// A refusal at the value being read. Its path is filled in on the way back
/// up (`within`), so a document that parses allocates no paths at all.
fn fail<T>(message: impl Into<String>) -> Result<T, ContractError> {
    Err(ContractError {
        path: Vec::new(),
        message: message.into(),
    })
}

trait Within<T> {
    /// Name the key or index this result was read from; paths are collected
    /// innermost first and reversed once at the top.
    fn within(self, segment: impl FnOnce() -> String) -> Result<T, ContractError>;
}

impl<T> Within<T> for Result<T, ContractError> {
    fn within(self, segment: impl FnOnce() -> String) -> Result<T, ContractError> {
        self.map_err(|mut error| {
            error.path.push(segment());
            error
        })
    }
}

fn finish<T>(result: Result<T, ContractError>) -> Result<T, ContractError> {
    result.map_err(|mut error| {
        error.path.reverse();
        error
    })
}

fn kind_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn expect_object(value: Value) -> Result<Attrs, ContractError> {
    match value {
        Value::Object(map) => Ok(map),
        other => fail(format!("expected object, received {}", kind_name(&other))),
    }
}

/// `z.string().min(1)`, for a key that must be present.
fn required_type(value: Option<Value>) -> Result<String, ContractError> {
    match value {
        Some(Value::String(text)) if !text.is_empty() => Ok(text),
        Some(Value::String(_)) => fail("too small: expected string to have >=1 characters"),
        Some(other) => fail(format!("expected string, received {}", kind_name(&other))),
        None => fail("expected string, received undefined"),
    }
}

/// `z.record(z.string(), z.unknown()).optional()`. A key that is present must
/// hold an object: JSON has no `undefined`, and Zod refuses `null` here.
fn optional_attrs(value: Option<Value>) -> Result<Option<Attrs>, ContractError> {
    match value {
        None => Ok(None),
        Some(Value::Object(map)) => Ok(Some(map)),
        Some(other) => fail(format!("expected record, received {}", kind_name(&other))),
    }
}

fn optional_array(value: Option<Value>) -> Result<Option<Vec<Value>>, ContractError> {
    match value {
        None => Ok(None),
        Some(Value::Array(items)) => Ok(Some(items)),
        Some(other) => fail(format!("expected array, received {}", kind_name(&other))),
    }
}

fn mark_from(value: Value) -> Result<Mark, ContractError> {
    let mut object = expect_object(value)?;
    let kind = required_type(object.remove("type")).within(|| "type".into())?;
    let attrs = optional_attrs(object.remove("attrs")).within(|| "attrs".into())?;
    Ok(Mark { kind, attrs })
}

fn nodes_from(items: Vec<Value>) -> Result<Vec<DocNode>, ContractError> {
    let mut nodes = Vec::with_capacity(items.len());
    for (index, item) in items.into_iter().enumerate() {
        nodes.push(DocNode::read(item).within(|| index.to_string())?);
    }
    Ok(nodes)
}

impl DocNode {
    /// Parse one node exactly as `DocNodeSchema` would.
    pub fn from_value(value: Value) -> Result<Self, ContractError> {
        finish(Self::read(value))
    }

    fn read(value: Value) -> Result<Self, ContractError> {
        let mut object = expect_object(value)?;
        let kind = required_type(object.remove("type")).within(|| "type".into())?;
        let attrs = optional_attrs(object.remove("attrs")).within(|| "attrs".into())?;
        let content = match optional_array(object.remove("content")).within(|| "content".into())? {
            None => None,
            Some(items) => Some(nodes_from(items).within(|| "content".into())?),
        };
        let marks = match optional_array(object.remove("marks")).within(|| "marks".into())? {
            None => None,
            Some(items) => {
                let mut marks = Vec::with_capacity(items.len());
                for (index, item) in items.into_iter().enumerate() {
                    marks.push(
                        mark_from(item)
                            .within(|| index.to_string())
                            .within(|| "marks".into())?,
                    );
                }
                Some(marks)
            }
        };
        let text = match object.remove("text") {
            None => None,
            Some(Value::String(text)) => Some(text),
            Some(other) => {
                return fail(format!("expected string, received {}", kind_name(&other)))
                    .within(|| "text".into())
            }
        };
        Ok(DocNode {
            kind,
            attrs,
            content,
            marks,
            text,
        })
    }

    pub fn attr(&self, name: &str) -> Option<&Value> {
        self.attrs.as_ref()?.get(name)
    }

    pub fn attr_str(&self, name: &str) -> Option<&str> {
        self.attr(name)?.as_str()
    }

    pub fn children(&self) -> &[DocNode] {
        self.content.as_deref().unwrap_or(&[])
    }
}

impl NoteDoc {
    /// Parse a document exactly as `NoteDocSchema` would.
    pub fn from_value(value: Value) -> Result<Self, ContractError> {
        finish(Self::read(value))
    }

    fn read(value: Value) -> Result<Self, ContractError> {
        let mut object = expect_object(value)?;
        match object.remove("type") {
            Some(Value::String(kind)) if kind == "doc" => {}
            _ => return fail("invalid input: expected \"doc\"").within(|| "type".into()),
        }
        let attrs = optional_attrs(object.remove("attrs")).within(|| "attrs".into())?;
        let content = match optional_array(object.remove("content")).within(|| "content".into())? {
            // `.default([])`.
            None => Vec::new(),
            Some(items) => nodes_from(items).within(|| "content".into())?,
        };
        Ok(NoteDoc { attrs, content })
    }

    pub fn from_json(json: &str) -> Result<Self, ContractError> {
        Self::from_value(parse_json(json)?)
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("a document always serialises")
    }
}

impl DocNode {
    pub fn from_json(json: &str) -> Result<Self, ContractError> {
        Self::from_value(parse_json(json)?)
    }
}

/// The deepest nesting of arrays and objects in a JSON text, read without
/// parsing it (strings are skipped, escapes included). Stops counting at
/// `limit + 1`.
pub fn json_depth(json: &str, limit: usize) -> usize {
    let mut depth = 0usize;
    let mut deepest = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for byte in json.bytes() {
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'[' | b'{' => {
                depth += 1;
                if depth > deepest {
                    deepest = depth;
                    if deepest > limit {
                        return deepest;
                    }
                }
            }
            b']' | b'}' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    deepest
}

/// `JSON.parse`, with the nesting bounded first. Duplicate keys keep the last
/// value, as `JSON.parse` does.
pub fn parse_json(json: &str) -> Result<Value, ContractError> {
    if json_depth(json, MAX_JSON_DEPTH) > MAX_JSON_DEPTH {
        return fail(format!("nested more than {MAX_JSON_DEPTH} deep"));
    }
    let mut deserializer = serde_json::Deserializer::from_str(json);
    deserializer.disable_recursion_limit();
    let value = Value::deserialize(&mut deserializer)
        .and_then(|value| deserializer.end().map(|()| value))
        .or_else(|error| fail(format!("invalid JSON: {error}")))?;
    Ok(value)
}

// ---------------------------------------------------------------------------
// Typed views of the attributes the core's rules read
// ---------------------------------------------------------------------------

pub mod kinds {
    pub const DOC: &str = "doc";
    pub const PARAGRAPH: &str = "paragraph";
    pub const HEADING: &str = "heading";
    pub const TEXT: &str = "text";
    pub const WIKI_LINK: &str = "wikiLink";
    pub const MIND_MAP: &str = "mindMap";
    pub const DRAWING: &str = "drawing";
    pub const EXCALIDRAW: &str = "excalidraw";
    pub const IMAGE: &str = "image";
    pub const TABLE: &str = "table";
    pub const MATH: &str = "math";
    pub const MATH_BLOCK: &str = "mathBlock";
    pub const TASK_REF: &str = "taskRef";
    pub const FOOTNOTE: &str = "footnote";
}

/// Where in a recording a block was typed (`recording/anchors.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioAnchor {
    pub recording_id: String,
    pub offset_ms: u64,
}

/// The slide a block was typed against (`slides/anchors.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideAnchor {
    pub attachment_id: String,
    pub page: u32,
}

const MAX_SLIDE_PAGE: u64 = 99_999;

fn is_anchor_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `Number.isInteger(n) && n >= 0`, read from JSON.
fn whole_number(value: &Value) -> Option<u64> {
    if let Some(n) = value.as_u64() {
        return Some(n);
    }
    let n = value.as_f64()?;
    (n.is_finite() && n >= 0.0 && n.fract() == 0.0 && n <= u64::MAX as f64).then_some(n as u64)
}

/// `id@digits` with the digits bounded by `max_digits`.
fn split_anchor(value: &str, max_digits: usize, no_leading_zero: bool) -> Option<(&str, u64)> {
    let (id, digits) = value.rsplit_once('@')?;
    if !is_anchor_id(id) || digits.is_empty() || digits.len() > max_digits {
        return None;
    }
    if !digits.bytes().all(|b| b.is_ascii_digit()) || (no_leading_zero && digits.starts_with('0')) {
        return None;
    }
    Some((id, digits.parse().ok()?))
}

impl AudioAnchor {
    /// `parseAudioAnchor`: `id@ms` as stored in HTML, or the JSON object.
    pub fn read(value: &Value) -> Option<Self> {
        match value {
            Value::String(text) => split_anchor(text, 10, false).map(|(id, ms)| AudioAnchor {
                recording_id: id.to_owned(),
                offset_ms: ms,
            }),
            Value::Object(map) => {
                let id = map.get("recordingId")?.as_str()?;
                let offset_ms = whole_number(map.get("offsetMs")?)?;
                is_anchor_id(id).then(|| AudioAnchor {
                    recording_id: id.to_owned(),
                    offset_ms,
                })
            }
            _ => None,
        }
    }
}

impl SlideAnchor {
    /// `parseSlideAnchor`: `id@page` in HTML, or the JSON object.
    pub fn read(value: &Value) -> Option<Self> {
        let (id, page) = match value {
            Value::String(text) => split_anchor(text, 5, true)?,
            Value::Object(map) => (
                map.get("attachmentId")?.as_str()?,
                whole_number(map.get("page")?)?,
            ),
            _ => return None,
        };
        (is_anchor_id(id) && (1..=MAX_SLIDE_PAGE).contains(&page)).then(|| SlideAnchor {
            attachment_id: id.to_owned(),
            page: page as u32,
        })
    }
}

/// A `[[Title|id]]` link. `label` is presentation only (an Obsidian alias).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikiLinkView<'a> {
    pub note_id: Option<&'a str>,
    pub title: &'a str,
    pub label: Option<&'a str>,
}

/// A mind map block: the tree, and the SVG every export draws.
#[derive(Debug, Clone, PartialEq)]
pub struct MindMapView<'a> {
    pub data: Option<&'a Value>,
    pub svg: &'a str,
    pub title: &'a str,
}

/// A drawing block: the stored SVG is what exports draw, never re-rendered.
#[derive(Debug, Clone, PartialEq)]
pub struct DrawingView<'a> {
    pub svg: &'a str,
    pub title: &'a str,
}

impl DocNode {
    pub fn audio_anchor(&self) -> Option<AudioAnchor> {
        AudioAnchor::read(self.attr("audioAnchor")?)
    }

    pub fn slide_anchor(&self) -> Option<SlideAnchor> {
        SlideAnchor::read(self.attr("slideAnchor")?)
    }

    pub fn wiki_link(&self) -> Option<WikiLinkView<'_>> {
        (self.kind == kinds::WIKI_LINK).then(|| WikiLinkView {
            note_id: self.attr_str("noteId").filter(|id| !id.is_empty()),
            title: self.attr_str("title").unwrap_or(""),
            label: self.attr_str("label").filter(|label| !label.is_empty()),
        })
    }

    pub fn mind_map(&self) -> Option<MindMapView<'_>> {
        (self.kind == kinds::MIND_MAP).then(|| MindMapView {
            data: self.attr("data").filter(|data| !data.is_null()),
            svg: self.attr_str("svg").unwrap_or(""),
            title: self.attr_str("title").unwrap_or("Mind map"),
        })
    }

    pub fn drawing(&self) -> Option<DrawingView<'_>> {
        (self.kind == kinds::DRAWING || self.kind == kinds::EXCALIDRAW).then(|| DrawingView {
            svg: self.attr_str("svg").unwrap_or(""),
            title: self.attr_str("title").unwrap_or("Drawing"),
        })
    }
}

impl MindMapView<'_> {
    /// The labels of a stored map's nodes, in order. Defensive: a map that
    /// arrived in a restored backup is not guaranteed to be well formed.
    pub fn labels(&self) -> Vec<&str> {
        let Some(nodes) = self
            .data
            .and_then(|data| data.get("nodes"))
            .and_then(Value::as_array)
        else {
            return Vec::new();
        };
        nodes
            .iter()
            .filter_map(|node| node.get("label").and_then(Value::as_str))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_document_round_trips_and_drops_unknown_keys() {
        let doc = NoteDoc::from_value(json!({
            "type": "doc",
            "extra": 1,
            "content": [{
                "type": "paragraph",
                "attrs": { "audioAnchor": { "recordingId": "rec_1", "offsetMs": 1200 } },
                "content": [{ "type": "text", "text": "Hi", "marks": [{ "type": "bold", "x": 1 }] }]
            }]
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(&doc).unwrap(),
            json!({
                "type": "doc",
                "content": [{
                    "type": "paragraph",
                    "attrs": { "audioAnchor": { "recordingId": "rec_1", "offsetMs": 1200 } },
                    "content": [{ "type": "text", "text": "Hi", "marks": [{ "type": "bold" }] }]
                }]
            })
        );
        assert_eq!(
            doc.content[0].audio_anchor(),
            Some(AudioAnchor {
                recording_id: "rec_1".into(),
                offset_ms: 1200
            })
        );
    }

    #[test]
    fn content_defaults_to_empty() {
        let doc = NoteDoc::from_json(r#"{"type":"doc"}"#).unwrap();
        assert_eq!(doc.to_json(), r#"{"type":"doc","content":[]}"#);
    }

    #[test]
    fn refusals_name_the_path() {
        let error =
            NoteDoc::from_json(r#"{"type":"doc","content":[{"type":"p","marks":[{"type":""}]}]}"#)
                .unwrap_err();
        assert_eq!(error.path, ["content", "0", "marks", "0", "type"]);
        assert!(NoteDoc::from_json(r#"{"type":"doc","attrs":null}"#).is_err());
        assert!(
            NoteDoc::from_json(r#"{"type":"doc","content":[{"type":"p","attrs":[]}]}"#).is_err()
        );
        assert!(NoteDoc::from_json(r#"{"type":"note"}"#).is_err());
        assert!(DocNode::from_json(r#"{"text":"x"}"#).is_err());
    }

    #[test]
    fn nesting_is_bounded_before_parsing() {
        let deep = format!("{}{}", "[".repeat(600), "]".repeat(600));
        assert!(parse_json(&deep).unwrap_err().message.contains("500"));
        let fine = format!("{}{}", "[".repeat(400), "]".repeat(400));
        assert!(parse_json(&fine).is_ok());
        assert_eq!(json_depth(r#"{"a":"[[[\"]"}"#, 10), 1);
    }

    #[test]
    fn anchors_read_as_their_typescript_readers_do() {
        assert_eq!(
            AudioAnchor::read(&json!("rec-1@0")),
            Some(AudioAnchor {
                recording_id: "rec-1".into(),
                offset_ms: 0
            })
        );
        assert_eq!(AudioAnchor::read(&json!("rec 1@0")), None);
        assert_eq!(
            AudioAnchor::read(&json!({ "recordingId": "r", "offsetMs": -1 })),
            None
        );
        assert_eq!(
            AudioAnchor::read(&json!({ "recordingId": "r", "offsetMs": 2.5 })),
            None
        );
        assert_eq!(
            AudioAnchor::read(&json!({ "recordingId": "r", "offsetMs": 3.0 }))
                .unwrap()
                .offset_ms,
            3
        );
        assert_eq!(SlideAnchor::read(&json!("deck@14")).unwrap().page, 14);
        assert_eq!(SlideAnchor::read(&json!("deck@0")), None);
        assert_eq!(SlideAnchor::read(&json!("deck@01")), None);
        assert_eq!(
            SlideAnchor::read(&json!({ "attachmentId": "deck", "page": 100000 })),
            None
        );
    }

    #[test]
    fn views_read_links_maps_and_drawings() {
        let link = DocNode::from_value(json!({
            "type": "wikiLink", "attrs": { "noteId": "n1", "title": "Week 4", "label": "damping" }
        }))
        .unwrap();
        let view = link.wiki_link().unwrap();
        assert_eq!(
            (view.note_id, view.title, view.label),
            (Some("n1"), "Week 4", Some("damping"))
        );
        let map = DocNode::from_value(json!({
            "type": "mindMap", "attrs": { "data": { "nodes": [{ "label": "A" }, { "x": 1 }, { "label": "B" }] }, "svg": "<svg/>" }
        }))
        .unwrap();
        assert_eq!(map.mind_map().unwrap().labels(), ["A", "B"]);
        assert_eq!(map.mind_map().unwrap().svg, "<svg/>");
        let drawing = DocNode::from_value(json!({ "type": "drawing" })).unwrap();
        assert_eq!(drawing.drawing().unwrap().title, "Drawing");
    }
}

// Test-only spike. NoteDoc serializes a literal tag that is not a Rust field.
#[test]
fn generated_document_types() {
    use ts_rs::{Config, TS};
    let config = Config::default();
    let mut types = String::from("// Generated by generated_document_types. Test only.\n");
    for declaration in [
        Mark::decl(&config),
        DocNode::decl(&config),
        NoteDoc::decl(&config),
    ] {
        types.push_str(&format!("export {declaration}\n"));
    }
    types.push_str("export type WireDoc = NoteDoc & { type: 'doc' };\n");
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../src/lib/core/fixtures/docTypes.generated.ts");
    if std::env::var_os("NB_GENERATE_DOC_TYPES").is_some() {
        std::fs::write(&path, &types).unwrap();
    }
    assert_eq!(std::fs::read_to_string(path).unwrap(), types);
}
