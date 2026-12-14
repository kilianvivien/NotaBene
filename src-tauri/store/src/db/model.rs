//! Wire types shared with the TypeScript layer.
//!
//! `camelCase` on the wire, `snake_case` in Rust, `snake_case` in SQL. These
//! structs are the Rust half of `src/lib/schema/schema.ts` — when one changes,
//! the other has to.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use notabene_core::library::{Course, CourseMeeting, Section, Tag};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub course_id: Option<String>,
    pub section_id: Option<String>,
    pub title: String,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub doc: Value,
    pub plain_text: String,
    pub tag_ids: Vec<String>,
    pub pinned: bool,
    pub archived: bool,
    pub trashed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub order: i64,
    /// `"{source}:{path}"` for a note an importer wrote, e.g.
    /// `obsidian:Physics/Week 4.md`. A path rather than a content hash, so
    /// importing the same vault twice is a decision the preview can offer
    /// rather than a silent duplicate. Defaulted so a payload written before
    /// schema v9 still deserialises.
    #[serde(default)]
    pub import_key: Option<String>,
    /// When the importer last wrote the note. Distinct from `created_at`,
    /// which keeps the source file's own date.
    #[serde(default)]
    pub imported_at: Option<String>,
    /// `{meetingId}:{YYYY-MM-DD}` for the note `lecture.start` opened for one
    /// meeting on one day (schema v10), so a renamed note is still today's
    /// lecture.
    #[serde(default)]
    pub lecture_key: Option<String>,
}

/// What the note list renders — everything but the document itself.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    pub id: String,
    pub course_id: Option<String>,
    pub section_id: Option<String>,
    pub title: String,
    pub tag_ids: Vec<String>,
    pub pinned: bool,
    pub archived: bool,
    pub trashed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub order: i64,
    pub snippet: String,
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdf_hit: Option<PdfHit>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfHit {
    pub attachment_id: String,
    pub page: u32,
}

/// A summary with the relevance score that put it there.
///
/// Nested rather than flattened so `NoteSummary` — which five call sites and an
/// MCP payload already depend on — keeps its exact shape. A score belongs to a
/// query result, not to a note.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMatch {
    pub note: NoteSummary,
    pub score: f64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub note_id: String,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub doc: Value,
    pub title: String,
    pub cause: String,
    pub run_id: Option<String>,
    pub created_at: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub id: String,
    pub note_id: String,
    pub title: String,
    pub cause: String,
    pub run_id: Option<String>,
    pub created_at: String,
}

#[cfg_attr(any(test, feature = "bindings"), derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub mime: String,
    pub bytes: i64,
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
    pub created_at: String,
}

pub use notabene_core::library::{Attachment, PdfAnnotation, PdfAnnotationRect};

/// One audio attachment and what it costs on disk (plan §6 item 7). Crosses
/// IPC for Settings → Recording's storage list; it is a read of library rows,
/// never stored, so it is not in `Library` and moves no `SCHEMA_VERSION`.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingUsage {
    pub attachment_id: String,
    pub note_id: String,
    pub course_id: Option<String>,
    pub asset_id: String,
    pub mime: String,
    pub bytes: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearch {
    pub id: String,
    pub name: String,
    pub query: String,
    pub created_at: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTemplate {
    pub id: String,
    pub name: String,
    pub course_id: Option<String>,
    pub title_pattern: String,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub doc: Value,
    pub tag_ids: Vec<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backlink {
    pub source_id: String,
    pub source_title: String,
    pub snippet: String,
    pub updated_at: String,
}

/// One note as the graph view draws it: enough to place, colour and filter a
/// node, and nothing of the document.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub course_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub updated_at: String,
    /// Characters of text in the note. What a dot's size is drawn from, so a
    /// library with no links yet still shows which notes carry the weight.
    pub size: i64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub source_id: String,
    pub target_id: String,
}

/// Not part of `Library`: it is derived from `notes` and `note_links` on every
/// read, so it has nothing to say in a backup.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    /// Unlinked mentions, as edges. Empty unless they were asked for.
    pub mentions: Vec<GraphEdge>,
}

/// A note that names another by title without linking to it.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkedMention {
    pub source_id: String,
    pub source_title: String,
    pub snippet: String,
    pub updated_at: String,
}

pub use notabene_core::library::{Recurrence, Task};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskNoteLink {
    pub task_id: String,
    pub note_id: String,
    pub origin: String,
}

/// Mirrors `TaskQuery` in `LibraryAdapter.ts`. `course_id` and `parent_id` are
/// double options for the same reason `NoteQuery::course_id` is: "unfiled" and
/// "top level" are real questions, distinct from "no constraint".
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(optional_fields))]
pub struct TaskQuery {
    pub text: Option<String>,
    pub status: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub course_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub parent_id: Option<Option<String>>,
    pub note_id: Option<String>,
    pub due_before: Option<String>,
    /// `live` (the default), `trashed`, or `all`.
    pub scope: Option<String>,
    /// `due` (the default), `created`, `updated`, `priority`, or `manual`.
    pub sort: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// A word a student has told NotaBene about, for one course: one to suggest
/// while they type, or one never to suggest again.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseTerm {
    pub id: String,
    pub course_id: String,
    pub term: String,
    /// `accepted` or `rejected`.
    pub status: String,
    /// `user` or `ai` — who put it on the list, never who typed it.
    pub source: String,
    pub created_at: String,
}

/// The text of one note, for building a course's vocabulary. Deliberately not
/// a `Note`: the document JSON is the expensive half of a row and the harvest
/// never reads it.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteText {
    pub id: String,
    pub title: String,
    pub plain_text: String,
}

/// A note an importer wrote, as much of it as planning a re-import needs:
/// enough to tell unchanged from changed, and changed from edited here since.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedNote {
    pub id: String,
    pub import_key: String,
    pub title: String,
    pub plain_text: String,
    pub updated_at: String,
    pub imported_at: Option<String>,
    pub trashed_at: Option<String>,
}

/// One note's title, for keeping imported titles from colliding with it.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTitle {
    pub id: String,
    pub title: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub schema_version: i64,
    pub exported_at: String,
    pub app_version: String,
    pub courses: Vec<Course>,
    pub sections: Vec<Section>,
    pub notes: Vec<Note>,
    pub tags: Vec<Tag>,
    pub assets: Vec<Asset>,
    pub attachments: Vec<Attachment>,
    pub snapshots: Vec<Snapshot>,
    pub saved_searches: Vec<SavedSearch>,
    pub templates: Vec<NoteTemplate>,
    pub tasks: Vec<Task>,
    pub task_note_links: Vec<TaskNoteLink>,
    /// Absent from libraries written before v8, which had no vocabulary.
    #[serde(default)]
    pub course_terms: Vec<CourseTerm>,
}

/// Mirrors `NoteQuery` in `LibraryAdapter.ts`. Every field is optional, and
/// `None` means "no constraint" rather than "match null" — except `course_id`,
/// where the inbox genuinely needs to ask for notes with no course. That is
/// why it is a double option.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, ts(optional_fields))]
pub struct NoteQuery {
    pub pdf_pages: Option<bool>,
    pub text: Option<String>,
    pub text_expression: Option<NoteTextExpression>,
    #[serde(default, deserialize_with = "double_option")]
    pub course_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub section_id: Option<Option<String>>,
    pub tag_ids: Option<Vec<String>>,
    pub has: Option<Vec<String>>,
    pub created_after: Option<String>,
    pub created_before: Option<String>,
    pub pinned: Option<bool>,
    pub scope: Option<String>,
    pub sort: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    /// How the words of `text` combine: `"all"` (the default, and what every
    /// caller before retrieval wanted) or `"any"`. Only the ranked search path
    /// sets `"any"` — ANDing every word of a natural-language question is a
    /// guaranteed empty result.
    pub text_match: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Deserialize)]
pub struct NoteSearchTerm {
    pub text: String,
    pub phrase: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Deserialize)]
pub struct NoteTextExpression {
    pub groups: Vec<Vec<NoteSearchTerm>>,
    pub exclude: Vec<NoteSearchTerm>,
}

/// Distinguish an absent key from an explicit `null`.
fn double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRetentionPolicy {
    pub(crate) keep_all_days: f64,
    pub(crate) keep_hourly_days: f64,
    pub(crate) keep_daily_days: f64,
    #[serde(default)]
    pub(crate) forever: bool,
}
