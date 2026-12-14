//! Wire types shared with the TypeScript layer.
//!
//! `camelCase` on the wire, `snake_case` in Rust, `snake_case` in SQL. These
//! structs are the Rust half of `src/lib/schema/schema.ts` — when one changes,
//! the other has to.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Course {
    pub id: String,
    pub name: String,
    pub color: String,
    pub icon: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub professor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub semester: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credits: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule: Option<String>,
    pub order: i64,
    pub archived: bool,
    pub created_at: String,
    pub updated_at: String,
    /// The timetable (schema v10), stored as `meetings_json`. A handful per
    /// course, travelling with it, never queried across courses -- the same
    /// reasoning as a task's `recurrence_json`. Defaulted so a course written
    /// before v10 still deserialises.
    #[serde(default)]
    pub meetings: Vec<CourseMeeting>,
    /// `ask`, `always` or `never` (schema v10): whether *Start lecture*
    /// records.
    #[serde(default = "default_lecture_recording")]
    pub lecture_recording: String,
    /// A notification when a meeting starts (schema v10). Off by default.
    #[serde(default)]
    pub lecture_notify: bool,
}

fn default_lecture_recording() -> String {
    "ask".into()
}

/// One recurring class meeting. Times are floating local minutes from
/// midnight and dates are floating `YYYY-MM-DD`, for the reason
/// `recurrence.ts` computes in local time: a 10:00 lecture is at 10:00 on
/// both sides of a clock change. `src/lib/schema/` validates the shape.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseMeeting {
    pub id: String,
    /// The session's own name, when it is more than the course's.
    #[serde(default)]
    pub title: Option<String>,
    /// 0 = Sunday … 6 = Saturday.
    pub weekdays: Vec<i64>,
    pub start: i64,
    pub end: i64,
    #[serde(default)]
    pub location: Option<String>,
    pub from: String,
    pub until: String,
    #[serde(default)]
    pub skip: Vec<String>,
    #[serde(default)]
    pub template_id: Option<String>,
    /// `ics:{UID}` for a meeting a calendar import wrote.
    #[serde(default)]
    pub import_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    pub course_id: String,
    pub name: String,
    pub order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: String,
    pub namespace: Option<String>,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub course_id: Option<String>,
    pub section_id: Option<String>,
    pub title: String,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdf_hit: Option<PdfHit>,
}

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
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMatch {
    pub note: NoteSummary,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub note_id: String,
    pub doc: Value,
    pub title: String,
    pub cause: String,
    pub run_id: Option<String>,
    pub created_at: String,
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub mime: String,
    pub bytes: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<i64>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotationRect {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotation {
    pub id: String,
    pub page: i64,
    pub rects: Vec<PdfAnnotationRect>,
    pub text: String,
    pub comment: String,
    pub color: String,
    pub created_at: String,
    pub updated_at: String,
    /// `notabene` or `pdf` (schema v11). Defaulted so v10 rows read as ours.
    #[serde(default = "notabene_origin")]
    pub origin: String,
    #[serde(default)]
    pub external_key: Option<String>,
    #[serde(default)]
    pub imported_at: Option<String>,
}

fn notabene_origin() -> String {
    "notabene".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub note_id: String,
    pub asset_id: String,
    pub name: String,
    pub created_at: String,
    pub annotations: Vec<PdfAnnotation>,
    /// The page a web link was saved from; `None` for a file.
    pub url: Option<String>,
    /// When that snapshot was taken; `None` for a file.
    pub fetched_at: Option<String>,
    /// Every external key ever imported from the file (schema v11).
    #[serde(default)]
    pub imported_annotation_keys: Vec<String>,
}

/// One audio attachment and what it costs on disk (plan §6 item 7). Crosses
/// IPC for Settings → Recording's storage list; it is a read of library rows,
/// never stored, so it is not in `Library` and moves no `SCHEMA_VERSION`.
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearch {
    pub id: String,
    pub name: String,
    pub query: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTemplate {
    pub id: String,
    pub name: String,
    pub course_id: Option<String>,
    pub title_pattern: String,
    pub doc: Value,
    pub tag_ids: Vec<String>,
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub source_id: String,
    pub target_id: String,
}

/// Not part of `Library`: it is derived from `notes` and `note_links` on every
/// read, so it has nothing to say in a backup.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryGraph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    /// Unlinked mentions, as edges. Empty unless they were asked for.
    pub mentions: Vec<GraphEdge>,
}

/// A note that names another by title without linking to it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkedMention {
    pub source_id: String,
    pub source_title: String,
    pub snippet: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recurrence {
    pub freq: String,
    pub interval: i64,
    /// 0 = Sunday … 6 = Saturday. Only read when `freq` is `weekly`.
    pub weekdays: Vec<i64>,
    /// The day of the month a monthly task belongs to (schema v9). It lives in
    /// `recurrence_json`, so it needed no column; defaulted so a rule written
    /// before it still reads.
    #[serde(default)]
    pub month_day: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub details: String,
    pub status: String,
    pub priority: String,
    pub course_id: Option<String>,
    pub parent_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub due_at: Option<String>,
    pub remind_at: Option<String>,
    pub reminded_at: Option<String>,
    pub recurrence: Option<Recurrence>,
    pub completed_at: Option<String>,
    pub last_completed_at: Option<String>,
    pub trashed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub order: i64,
    /// `ics:{UID}` for a task a calendar import wrote. Same schema step as
    /// `Note::import_key`, so the migration is exercised once.
    #[serde(default)]
    pub import_key: Option<String>,
}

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
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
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
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteText {
    pub id: String,
    pub title: String,
    pub plain_text: String,
}

/// A note an importer wrote, as much of it as planning a re-import needs:
/// enough to tell unchanged from changed, and changed from edited here since.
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
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTitle {
    pub id: String,
    pub title: String,
}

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
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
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

#[derive(Debug, Clone, Deserialize)]
pub struct NoteSearchTerm {
    pub text: String,
    pub phrase: bool,
}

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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRetentionPolicy {
    pub(crate) keep_all_days: f64,
    pub(crate) keep_hourly_days: f64,
    pub(crate) keep_daily_days: f64,
    #[serde(default)]
    pub(crate) forever: bool,
}
