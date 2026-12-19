//! Library values shared by SQLite and the browser command runtime.
use serde::{Deserialize, Serialize};

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Course {
    pub id: String,
    pub name: String,
    pub color: String,
    pub icon: String,
    #[cfg_attr(feature = "bindings", ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub professor: Option<String>,
    #[cfg_attr(feature = "bindings", ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub semester: Option<String>,
    #[cfg_attr(feature = "bindings", ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credits: Option<i64>,
    #[cfg_attr(feature = "bindings", ts(optional))]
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
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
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

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    pub course_id: String,
    pub name: String,
    pub order: i64,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: String,
    pub namespace: Option<String>,
    pub name: String,
    pub color: String,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfAnnotationRect {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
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

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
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

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub course_id: Option<String>,
    pub section_id: Option<String>,
    pub title: String,
    #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
    pub doc: serde_json::Value,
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

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearch {
    pub id: String,
    pub name: String,
    pub query: String,
    pub created_at: String,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTemplate {
    pub id: String,
    pub name: String,
    pub course_id: Option<String>,
    pub title_pattern: String,
    #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
    pub doc: serde_json::Value,
    pub tag_ids: Vec<String>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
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
