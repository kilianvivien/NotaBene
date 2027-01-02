//! The MCP tool surface exposed to local coding agents.
//!
//! Every read except `get_app_state` runs natively, against the store
//! (`native.rs`). `get_app_state` asks the webview while the window is open
//! and answers an empty state itself while it is closed. The bridge coordinates
//! held documents, provider proposals and interactive export renderers.
//!
//! Note what is missing: there is no permanent-delete or empty-Trash tool.
//! Agents may use recoverable Trash, but no amount of model confusion can purge
//! a student's notes (PRD §5.7).

use std::sync::Arc;
use std::time::Duration;

use notabene_core::agent;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, InitializeResult, ServerCapabilities};
use rmcp::service::{RequestContext, RoleServer};
use rmcp::{tool, tool_handler, tool_router, ErrorData, ServerHandler};
use serde_json::{json, Value};

use super::bridge::{BridgeCallError, ClientInfo, McpBridge};

/// Time budget for reads, including those that need live app state.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// Writes may wait on an autosave flush or a busy editor.
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
/// A study feature waits on the student's configured model before it writes,
/// and reading a long attachment may convert it first.
const MODEL_TIMEOUT: Duration = Duration::from_secs(300);
/// A lecture review is one model call per stretch of the lecture; an hour of
/// transcript is several of them back to back.
const REVIEW_TIMEOUT: Duration = Duration::from_secs(900);

/// Keep an explicit `null` apart from an absent key. Serde's default reads
/// both as `None`, which turned "top-level tasks only" into "every task" and
/// dropped "clear the due date" before it reached the app.
fn explicit_null<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    serde::Deserialize::deserialize(deserializer).map(Some)
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListNotesParams {
    /// Restrict to one course; omit for the whole library.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub course_id: Option<String>,
    /// `live`, `archived`, or `trashed`. Defaults to `live`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    /// Page size, 1–500. Defaults to 100.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u32>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SearchNotesParams {
    /// Same syntax as the in-app search box: free text plus `course:`, `tag:`,
    /// `prof:`, `semester:`, `type:`, `has:image|drawing|table|attachment`,
    /// `before:`/`after:`/`on:` (YYYY-MM-DD), and `is:pinned`.
    pub query: String,
    /// Include PDF pages and supplement live text matches with local semantic matches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub semantic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadNoteParams {
    pub note_id: String,
    /// `json` for the document tree, `markdown` for rendered text, `blocks`
    /// for indexed top-level Markdown blocks, or `both`. Defaults to `both`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NoteBlockPatchParams {
    /// Top-level block index from a `read_note` blocks response.
    pub index: u32,
    /// `insert`, `replace`, or `remove`.
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markdown: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateNoteParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub course_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section_id: Option<String>,
    /// Note body as Markdown; converted to the editor's document model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markdown: Option<String>,
    /// Lossless structured editor document. Do not supply with `markdown`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc: Option<Value>,
    /// Copy this exact saved revision instead of resending its body. May be
    /// combined with `prependMarkdown` for a summary or heading at the top.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy_from: Option<VersionedNoteParams>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prepend_markdown: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub append_markdown: Option<String>,
    /// Tags as `name` or `namespace:name`, e.g. `topic:derivatives`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNoteParams {
    pub note_id: String,
    /// `updatedAt` returned by read/list/search. The update is rejected if the
    /// user changed the note in the meantime.
    pub base_updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Replacement body as Markdown. The previous content is kept as a version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markdown: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc: Option<Value>,
    /// Insert new Markdown before the existing document without resending or
    /// replacing its unchanged body.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prepend_markdown: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub append_markdown: Option<String>,
    /// Targeted top-level block edits indexed against a `read_note` blocks
    /// response. Prefer this to replacing an otherwise unchanged long body.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patches: Option<Vec<NoteBlockPatchParams>>,
    /// Course id, or `null` to move the note to the Inbox.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub course_id: Option<Option<String>>,
    /// Section id, or `null` for the course root.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub section_id: Option<Option<String>>,
    /// Archive without putting the note in Trash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VersionedNoteParams {
    pub note_id: String,
    /// `updatedAt` returned by read/list/search.
    pub base_updated_at: String,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VersionedNotesParams {
    /// Notes to move, each with its concurrency token. Maximum 500.
    pub notes: Vec<VersionedNoteParams>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FindMentionsParams {
    /// Keep mentions with either end among these notes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_ids: Option<Vec<String>>,
    /// Keep mentions whose source note is in this course.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub course_id: Option<String>,
    /// Defaults to 100, maximum 500.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReviewLectureParams {
    /// The lecture note: the one typed during the recording.
    pub note_id: String,
    /// The recording to review against. Omitted: the newest one on the note
    /// that has a transcript.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment_id: Option<String>,
    /// Any of "missed", "stressed", "task". Omitted: all three.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kinds: Option<Vec<String>>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FindRelatedParams {
    /// The note to find related notes for.
    pub note_id: String,
    /// Keep only related notes in this course.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub course_id: Option<String>,
    /// Keep only related notes among these.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_ids: Option<Vec<String>>,
    /// Defaults to 30, maximum 100.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MentionLinkParams {
    /// The note that names the other one. It is the note that is edited.
    pub source_id: String,
    pub target_id: String,
    /// `sourceUpdatedAt` from notabene_find_mentions.
    pub base_updated_at: String,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkMentionsParams {
    /// Mentions to turn into links. Maximum 500.
    pub links: Vec<MentionLinkParams>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MergeNotesParams {
    /// Notes in the exact order they should appear in the merged document.
    pub notes: Vec<VersionedNoteParams>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// `keep`, `archive`, or recoverable `trash`. Defaults to `keep`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_fate: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveNotesParams {
    /// Notes to archive, each with its concurrency token. Maximum 500.
    pub notes: Vec<VersionedNoteParams>,
    /// `false` brings the notes back out of the archive. Defaults to `true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ManageTagsParams {
    /// A single note. Pass it with baseUpdatedAt, or pass `notes` instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    /// `updatedAt` returned by read/list/search.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_updated_at: Option<String>,
    /// Several notes at once, each with its concurrency token. Maximum 500.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<Vec<VersionedNoteParams>>,
    /// Tags to add, as `name` or `namespace:name`. Created if new.
    #[serde(default)]
    pub add: Vec<String>,
    /// Tag ids to remove.
    #[serde(default)]
    pub remove: Vec<String>,
    /// Rename global tags while managing these notes.
    #[serde(default)]
    pub rename: Vec<RenameTagParams>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenameTagParams {
    pub tag_id: String,
    pub name: String,
    /// Namespace string, or null for a plain tag.
    pub namespace: Value,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateCourseParams {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub professor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub semester: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportNotesParams {
    pub note_ids: Vec<String>,
    /// `markdown`, `html`, `pdf`, or `docx`.
    pub format: String,
    /// File name written inside Downloads/NotaBene exports. Path separators
    /// are refused by the app bridge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    /// Deprecated: retained for one release so old clients receive a clear
    /// migration error instead of writing to an unexpected location.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_toc: Option<bool>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateSectionParams {
    pub course_id: String,
    pub name: String,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MoveNoteParams {
    pub note_id: String,
    pub base_updated_at: String,
    /// Course id, or null for Inbox.
    pub course_id: Value,
    /// Section id, or null for the course root / Inbox.
    pub section_id: Value,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub create_section: Option<CreateSectionParams>,
    #[serde(default)]
    pub moves: Vec<MoveNoteParams>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListTasksParams {
    /// Any of `todo`, `inProgress`, `done`. Omit for every status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<Vec<String>>,
    /// Course id, or `null` for tasks filed under no course.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub course_id: Option<Option<String>>,
    /// `null` returns top-level tasks only; a task id returns its subtasks.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub parent_id: Option<Option<String>>,
    /// Tasks linked to this note, by an explicit link or an inline chip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_id: Option<String>,
    /// ISO-8601 instant; returns tasks due at or before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_before: Option<String>,
    /// `live` (default), `trashed`, or `all`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    /// `due` (default), `created`, `updated`, `priority`, or `manual`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<i64>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceParams {
    /// `daily`, `weekly`, or `monthly`.
    pub freq: String,
    /// Repeat every N periods. Defaults to 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval: Option<i64>,
    /// 0 = Sunday … 6 = Saturday. Only read when `freq` is `weekly`.
    #[serde(default)]
    pub weekdays: Vec<i64>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskParams {
    pub title: String,
    /// Plain-text detail. A task that wants a document should link to one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
    /// `todo` (default), `inProgress`, or `done`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// `none` (default), `low`, `medium`, or `high`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub course_id: Option<Option<String>>,
    /// Makes this a subtask. Subtasks are one level deep.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub parent_id: Option<Option<String>>,
    /// ISO-8601 instant the task is due.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub due_at: Option<Option<String>>,
    /// ISO-8601 instant to notify the student. Independent of `dueAt`.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub remind_at: Option<Option<String>>,
    /// Only a top-level task may repeat.
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub recurrence: Option<Option<RecurrenceParams>>,
    /// Notes to link the new task to.
    #[serde(default)]
    pub note_ids: Vec<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTaskParams {
    pub task_id: String,
    /// The task's current `updatedAt`. A concurrent edit returns a conflict.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
    /// Add plain text before or after existing details without resending them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prepend_details: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub append_details: Option<String>,
    /// Use `notabene_complete_task` to finish one — it handles subtasks and
    /// repeats, which setting the status directly does not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub course_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub due_at: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub remind_at: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "explicit_null",
        skip_serializing_if = "Option::is_none"
    )]
    pub recurrence: Option<Option<RecurrenceParams>>,
    /// `true` moves the task to recoverable Trash; `false` restores it.
    /// Permanent deletion is not available through this server.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed: Option<bool>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CompleteTaskParams {
    pub task_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_updated_at: Option<String>,
    /// `false` reopens a completed task. Defaults to `true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkTaskNoteParams {
    pub task_id: String,
    pub note_id: String,
    /// `false` detaches instead of attaching. Defaults to `true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked: Option<bool>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NoteIdParams {
    pub note_id: String,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadAttachmentParams {
    /// The note the attachment belongs to.
    pub note_id: String,
    /// From `notabene_list_annotations`.
    pub attachment_id: String,
    /// Character offset to start from; pass the previous call's `nextOffset`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u32>,
    /// Characters to return, 1 000–60 000. Defaults to 20 000.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_chars: Option<u32>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListVersionsParams {
    pub note_id: String,
    /// 1–100. Defaults to 30.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadVersionParams {
    pub note_id: String,
    /// From `notabene_list_versions`.
    pub version_id: String,
    /// `markdown` (default) or `blocks`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DefineParams {
    /// A word or short phrase, at most eight words.
    pub term: String,
    /// The passage the term appears in; it decides which sense is meant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_title: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GenerateFlashcardsParams {
    /// Source notes, at most ten.
    pub note_ids: Vec<String>,
    /// `basic`, `cloze`, or `mixed` (default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    /// 1–40 cards. Defaults to 12.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
    /// The note the deck is appended to, with its concurrency token.
    pub target: VersionedNoteParams,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizeNotesParams {
    /// Source notes, at most ten.
    pub note_ids: Vec<String>,
    /// Title of the new note. Omit to have it titled from its content.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// `summary` (default), `revision`, `outline`, `qa`, `glossary`, or `custom`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    /// The brief, required for the `custom` style.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VisualizeNoteParams {
    pub note_id: String,
    /// `updatedAt` returned by read/list/search.
    pub base_updated_at: String,
    /// `mindmap` (default) or `diagram`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Inline image asset id from read_note.images; reconstruct with a vision LLM.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_asset_id: Option<String>,
    /// Zero-based occurrence of that asset in the note (default 0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_occurrence: Option<usize>,
    /// `after` (default) or `replace`; only replace at the student's request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<String>,
}

#[derive(Clone)]
pub struct NotaBeneMcpServer {
    bridge: Arc<McpBridge>,
    reader: super::native::Reader,
    can_write: bool,
    /// Set for a call of the student's own agent: what to call it, and its turn.
    chat: Option<ClientInfo>,
}

fn timeout_error() -> Value {
    json!({
        "code": "APP_NOT_READY",
        "message": "NotaBene did not answer in time. Make sure the app window is open.",
        "recoverable": true
    })
}

impl NotaBeneMcpServer {
    fn client_of(&self, ctx: &RequestContext<RoleServer>) -> Option<ClientInfo> {
        self.chat.clone().or_else(|| {
            ctx.peer.peer_info().map(|info| ClientInfo {
                name: info.client_info.name.clone(),
                version: Some(info.client_info.version.clone()),
                run_id: None,
            })
        })
    }

    /// The same server, for one call in a turn of a chat.
    pub(crate) fn in_turn(&self, engine: &str, run_id: String) -> Self {
        let chat = ClientInfo {
            name: engine.into(),
            version: None,
            run_id: Some(run_id),
        };
        Self {
            chat: Some(chat),
            ..self.clone()
        }
    }

    async fn study_native(
        &self,
        study: super::native::Study,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        if let Some(refusal) = self.refuse_write() {
            return refusal;
        }
        let method = study.method();
        let timeout = if method == "review_lecture" {
            REVIEW_TIMEOUT
        } else {
            MODEL_TIMEOUT
        };
        let parsed = study.parse();
        let target = parsed
            .as_ref()
            .map(super::native::request_target)
            .unwrap_or(Value::Null);
        let outcome = match parsed {
            Ok(args) => {
                study
                    .run(
                        self.reader.store.clone(),
                        &self.bridge,
                        self.client_of(&ctx),
                        args,
                        timeout,
                    )
                    .await
            }
            Err(error) => Err(BridgeCallError::Tool(error)),
        };
        let result = outcome.map_err(|error| match error {
            BridgeCallError::Tool(payload) => payload,
            BridgeCallError::Timeout => timeout_error(),
            BridgeCallError::Emit(message) => {
                json!({"code":"internal_error","message":message,"recoverable":false})
            }
        });
        self.bridge
            .report_native(method, self.client_of(&ctx), target, &result);
        to_tool_result(result.map_err(BridgeCallError::Tool))
    }

    /// A write the server commits itself. Refused on a read-only pairing
    /// before its arguments are read, as a forwarded write is.
    async fn write_native(
        &self,
        write: super::native::Write,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        if let Some(refusal) = self.refuse_write() {
            return refusal;
        }
        if let Some(note_id) = write.reads_text_of() {
            self.bridge.flush_editor(note_id).await;
        }
        let method = write.method();
        let arguments = write.arguments()?;
        let target = super::native::request_target(&arguments);
        let timeout = write.timeout();
        let run_id = self.chat.as_ref().and_then(|chat| chat.run_id.clone());
        let running = write.commit(self.reader.store.clone(), self.bridge.lease(), run_id);
        let result = match tokio::time::timeout(timeout, running).await {
            Ok(Some(result)) => result,
            // The editor holds this note's text: the window applies the edit
            // beside the student's typing, and logs the call itself.
            Ok(None) => {
                let forwarded = self
                    .bridge
                    .call(method, arguments, self.client_of(&ctx), WRITE_TIMEOUT)
                    .await;
                return to_tool_result(forwarded.map_err(|error| match error {
                    BridgeCallError::Timeout => BridgeCallError::Tool(json!({
                        "code": "APP_NOT_READY",
                        "message": "The note is open in NotaBene and its editor did not answer in time; the change may still be applied. Read the note again before retrying.",
                        "recoverable": true
                    })),
                    other => other,
                }));
            }
            Err(_) => Err(json!({
                "code": "APP_NOT_READY",
                "message": "The library write timed out; it may not have been saved. Read the item again before retrying.",
                "recoverable": true
            })),
        };
        self.bridge
            .report_native(method, self.client_of(&ctx), target, &result);
        to_tool_result(result.map_err(BridgeCallError::Tool))
    }

    async fn read_native(
        &self,
        read: super::native::Read,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let method = read.method();
        let note_id = read.note_id().map(String::from);
        let result = tokio::time::timeout(read.timeout(), read.run(self.reader.clone()))
            .await
            .unwrap_or_else(|_| {
                Err(json!({
                    "code": "APP_NOT_READY",
                    "message": "The library read timed out. Try again.",
                    "recoverable": true
                }))
            });
        self.bridge
            .report_read(method, self.client_of(&ctx), note_id, &result);
        to_tool_result(result.map_err(BridgeCallError::Tool))
    }
}

/// Tool outcome → client-visible tool result.
pub(crate) fn to_tool_result(
    outcome: Result<Value, BridgeCallError>,
) -> Result<CallToolResult, ErrorData> {
    match outcome {
        Ok(value) => Ok(CallToolResult::success(vec![ContentBlock::text(
            value.to_string(),
        )])),
        Err(BridgeCallError::Tool(mut payload)) => {
            let said = |key: &str| payload[key].as_str().unwrap_or_default();
            let next = agent::advice(said("code"), said("message"), &payload["details"]);
            if let (Some(next), Some(error)) = (next, payload.as_object_mut()) {
                error.insert("next".into(), next.into());
            }
            Ok(CallToolResult::error(vec![ContentBlock::text(
                json!({ "error": payload }).to_string(),
            )]))
        }
        Err(BridgeCallError::Timeout) => Ok(CallToolResult::error(vec![ContentBlock::text(
            json!({ "error": timeout_error() }).to_string(),
        )])),
        Err(BridgeCallError::Emit(message)) => Err(ErrorData::internal_error(
            format!("NotaBene bridge failure: {message}"),
            None,
        )),
    }
}

fn to_args<T: serde::Serialize>(params: &T) -> Result<Value, ErrorData> {
    serde_json::to_value(params)
        .map_err(|err| ErrorData::internal_error(format!("argument encoding failed: {err}"), None))
}

#[tool_router]
impl NotaBeneMcpServer {
    pub(crate) fn new(
        bridge: Arc<McpBridge>,
        reader: super::native::Reader,
        can_write: bool,
    ) -> Self {
        Self {
            bridge,
            reader,
            can_write,
            chat: None,
        }
    }

    fn refuse_write(&self) -> Option<Result<CallToolResult, ErrorData>> {
        (!self.can_write).then(|| {
            Ok(CallToolResult::error(vec![ContentBlock::text(
                json!({
                    "error": {
                        "code": "PAIRING_READ_ONLY",
                        "message": "This NotaBene pairing is read-only. Enable write access in Settings → Connections to use this tool.",
                        "recoverable": false
                    }
                })
                .to_string(),
            )]))
        })
    }

    #[tool(
        name = "notabene_get_app_state",
        description = "Live NotaBene state: the note currently open, the task selected in the Tasks view, the active view, the current selection, and the app version. Call this first so you can act on what the user is looking at. `windowOpen: false` means NotaBene's window is closed and nothing is open or selected; `notice` then says what still works, in words to pass on to the user. Never guess which note they mean."
    )]
    pub async fn get_app_state(
        &self,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        // With the window closed nobody is looking at anything, so the state
        // is empty rather than whatever the hidden webview last showed, and
        // no answer is needed from it (owner, 2026-12-17).
        if !self.bridge.window_visible() {
            let result = Ok(super::native::closed_window_state(
                &self.bridge.app_version(),
            ));
            self.bridge
                .report_read("get_app_state", self.client_of(&ctx), None, &result);
            return to_tool_result(result.map_err(BridgeCallError::Tool));
        }
        to_tool_result(
            self.bridge
                .call(
                    "get_app_state",
                    Value::Null,
                    self.client_of(&ctx),
                    READ_TIMEOUT,
                )
                .await,
        )
    }

    #[tool(
        name = "notabene_list_courses",
        description = "List the student's courses with colour, professor, semester, sections, and timetable (`meetings`: weekdays 0 = Sunday, start/end in minutes from local midnight, the term's first and last day, and skipped days). Course ids from here are what the other tools take. The timetable is read-only."
    )]
    pub async fn list_courses(
        &self,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Courses, ctx).await
    }

    #[tool(
        name = "notabene_list_tags",
        description = "List the library's existing tags with ids, names, namespaces, and colours. Use this before organizing or composing tag-filtered searches so you reuse the student's taxonomy."
    )]
    pub async fn list_tags(
        &self,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Tags, ctx).await
    }

    #[tool(
        name = "notabene_list_notes",
        description = "Browse live, archived, or trashed notes, newest first, optionally within one course. Returns summaries with a text snippet and revision token — call notabene_read_note for the full document."
    )]
    pub async fn list_notes(
        &self,
        Parameters(params): Parameters<ListNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::ListNotes(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_search_notes",
        description = "Full-text search across the library using the same query syntax as the in-app search box. Diacritics-insensitive, so \"resume\" finds \"résumé\"."
    )]
    pub async fn search_notes(
        &self,
        Parameters(params): Parameters<SearchNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::SearchNotes(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_read_note",
        description = "Read one note as structured JSON, rendered Markdown, indexed top-level Markdown blocks for targeted edits, or both, along with its course and tags."
    )]
    pub async fn read_note(
        &self,
        Parameters(params): Parameters<ReadNoteParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        // What the student typed since the last autosave is part of the note.
        self.bridge.flush_editor(&params.note_id).await;
        self.read_native(super::native::Read::Note(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_list_tasks",
        description = "List the student's assignments and to-dos, filtered by status, course, due date, or the note they are linked to. Pass parentId: null for top-level tasks only; subtasks are returned by passing their parent's id."
    )]
    pub async fn list_tasks(
        &self,
        Parameters(params): Parameters<ListTasksParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Tasks(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_create_task",
        description = "Create a task and optionally link it to notes. Subtasks are one level deep, and only a top-level task may repeat."
    )]
    pub async fn create_task(
        &self,
        Parameters(params): Parameters<CreateTaskParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::CreateTask(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_update_task",
        description = "Update a task's title, details, priority, course, due date, reminder, or repeat. Use prependDetails or appendDetails when the existing details should remain instead of resending them. Pass the task's current updatedAt as baseUpdatedAt; a concurrent user edit returns a recoverable conflict. Set trashed: true to move it to recoverable Trash and trashed: false to restore it — permanent deletion is not available."
    )]
    pub async fn update_task(
        &self,
        Parameters(params): Parameters<UpdateTaskParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::UpdateTask(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_complete_task",
        description = "Tick a task off, or reopen it with done: false. Use this rather than setting the status directly: it closes the task's subtasks, and a repeating task rolls forward to its next occurrence instead of closing."
    )]
    pub async fn complete_task(
        &self,
        Parameters(params): Parameters<CompleteTaskParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::CompleteTask(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_link_task_note",
        description = "Attach a task to a note so each shows the other, or detach it with linked: false."
    )]
    pub async fn link_task_note(
        &self,
        Parameters(params): Parameters<LinkTaskNoteParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::LinkTaskNote(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_list_annotations",
        description = "A note's attachments, each with its PDF highlights and comments and the page they are on."
    )]
    pub async fn list_annotations(
        &self,
        Parameters(params): Parameters<NoteIdParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Annotations(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_read_attachment",
        description = "The extracted text of a document attached to a note, paged by characters: call again from nextOffset for the rest. A scanned PDF has no text until the student imports it with text recognition."
    )]
    pub async fn read_attachment(
        &self,
        Parameters(params): Parameters<ReadAttachmentParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Attachment(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_list_versions",
        description = "A note's saved versions, newest first, with why each was saved (autosave, AI, agent, restore, import). Read-only: restoring a version is the student's action."
    )]
    pub async fn list_versions(
        &self,
        Parameters(params): Parameters<ListVersionsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Versions(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_read_version",
        description = "One saved version of a note, as Markdown or indexed blocks, to compare with the note as it is now."
    )]
    pub async fn read_version(
        &self,
        Parameters(params): Parameters<ReadVersionParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Version(params), ctx)
            .await
    }
    #[tool(
        name = "notabene_define",
        description = "Define a word or short phrase in the sense the passage gives it, using the student's configured AI provider. Writes nothing, but spends the student's model budget, so it needs write access."
    )]
    pub async fn define(
        &self,
        Parameters(params): Parameters<DefineParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.study_native(super::native::Study::Define(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_generate_flashcards",
        description = "Run NotaBene's flashcard feature over up to ten notes with the student's configured AI provider, and append the deck to the target note as a self-test section. The target's previous state is kept as a version."
    )]
    pub async fn generate_flashcards(
        &self,
        Parameters(params): Parameters<GenerateFlashcardsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.study_native(super::native::Study::Cards(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_synthesize_notes",
        description = "Run NotaBene's synthesis feature over up to ten notes with the student's configured AI provider. Creates a new note beside its sources, tagged type:summary."
    )]
    pub async fn synthesize_notes(
        &self,
        Parameters(params): Parameters<SynthesizeNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.study_native(super::native::Study::Summary(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_visualize_note",
        description = "Run NotaBene's visualize feature with the student's configured LLM. Append a mind map or diagram, or pass imageAssetId and imageOccurrence from read_note.images to reconstruct an inline graphic with a vision model as editable Excalidraw shapes. placement is after (default) or replace (only if requested). Returns imageDrawingWarnings for uncertain content. Inline image asset ids are not attachment ids. The previous state is kept as a version."
    )]
    pub async fn visualize_note(
        &self,
        Parameters(params): Parameters<VisualizeNoteParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.study_native(super::native::Study::Visual(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_create_note",
        description = "Create a note from Markdown and file it under a course. To duplicate a note without making the model reproduce its body, pass copyFrom with its noteId and current baseUpdatedAt; prependMarkdown may add a short summary or heading before the exact copy. Autosave and version history apply exactly as they would to a note the student typed."
    )]
    pub async fn create_note(
        &self,
        Parameters(params): Parameters<CreateNoteParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::CreateNote(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_update_note",
        description = "Update a note's title, body, course, section, or archived flag. Prefer prependMarkdown, appendMarkdown, or indexed block patches when most of a long body remains unchanged; use full Markdown or doc only for an intentional whole-note replacement. Pass the note's current updatedAt as baseUpdatedAt; a concurrent user edit returns a recoverable conflict. The previous state is kept as a restorable agent version."
    )]
    pub async fn update_note(
        &self,
        Parameters(params): Parameters<UpdateNoteParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::UpdateNote(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_merge_notes",
        description = "Merge two or more notes into one in the exact supplied order. Source notes may be kept, archived, or moved to recoverable Trash. Every source needs its current updatedAt; permanent deletion is unavailable."
    )]
    pub async fn merge_notes(
        &self,
        Parameters(params): Parameters<MergeNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let untitled = self
            .bridge
            .untitled
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        self.write_native(super::native::Write::MergeNotes(params, untitled), ctx)
            .await
    }

    #[tool(
        name = "notabene_trash_notes",
        description = "Move one or more notes to recoverable Trash after checking each current updatedAt. This never permanently deletes anything; emptying or purging Trash is not exposed."
    )]
    pub async fn trash_notes(
        &self,
        Parameters(params): Parameters<VersionedNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::TrashNotes(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_restore_notes",
        description = "Restore one or more notes from Trash after checking each current updatedAt. Browse with notabene_list_notes scope=trashed first."
    )]
    pub async fn restore_notes(
        &self,
        Parameters(params): Parameters<VersionedNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::RestoreNotes(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_archive_notes",
        description = "Archive one or more notes after checking each current updatedAt, or bring them back with archived=false. Archiving hides a note from the main lists without deleting anything."
    )]
    pub async fn archive_notes(
        &self,
        Parameters(params): Parameters<ArchiveNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::ArchiveNotes(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_find_mentions",
        description = "Unlinked mentions: notes that name another note by its exact title without linking to it. Each result carries sourceId, sourceTitle, sourceUpdatedAt, targetId and targetTitle; total says how many exist beyond the limit. Filter with noteIds or courseId."
    )]
    pub async fn find_mentions(
        &self,
        Parameters(params): Parameters<FindMentionsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Mentions(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_find_related",
        description = "The notes related to one note, each with its reason: links_to and linked_from (wiki links), mentions and mentioned_by (the title named without a link), shares_terms (with the shared terms), close_in_meaning (by the local index) or linked_via (with the note both are linked with). Archived, trashed and transcript notes are left out of the term matches. Read-only; no model is called."
    )]
    pub async fn find_related(
        &self,
        Parameters(params): Parameters<FindRelatedParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.read_native(super::native::Read::Related(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_review_lecture",
        description = "Review a lecture note against the transcript of its recording, with the student's configured AI provider: points said in the lecture but missing from the notes (with the block each would follow), what the lecturer stressed (quoted from the transcript), and tasks or readings announced. Every row says why it is there and when it was said (`at`, as the lecture player shows it). Propose-only: nothing is written, and only the student can apply a review, in the app. It spends the student's model budget, so it needs write access. Refused, at no cost, for a note whose recording has not been transcribed."
    )]
    pub async fn review_lecture(
        &self,
        Parameters(params): Parameters<ReviewLectureParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.study_native(super::native::Study::Review(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_link_mentions",
        description = "Turn unlinked mentions into wiki links, in place, in the source note. Pass sourceUpdatedAt from notabene_find_mentions as baseUpdatedAt and send every link in one call: a note gains one version however many links it gets. Mentions that cannot be placed are returned in skipped rather than failing the call."
    )]
    pub async fn link_mentions(
        &self,
        Parameters(params): Parameters<LinkMentionsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::LinkMentions(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_manage_tags",
        description = "Add, remove, or rename tags. Pass one note as noteId with its current updatedAt as baseUpdatedAt, or many at once as notes: [{noteId, baseUpdatedAt}] — one call, not one per note. Tags may be plain (`revision`) or namespaced (`topic:derivatives`, `type:summary`); namespaced tags power the faceted search filters."
    )]
    pub async fn manage_tags(
        &self,
        Parameters(params): Parameters<ManageTagsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::ManageTags(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_create_course",
        description = "Create a course to file notes under. Colour and icon are assigned automatically."
    )]
    pub async fn create_course(
        &self,
        Parameters(params): Parameters<CreateCourseParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::CreateCourse(params), ctx)
            .await
    }

    #[tool(
        name = "notabene_export_notes",
        description = "Export selected notes into Downloads/NotaBene exports as Markdown, HTML, PDF, or DOCX. Pass a fileName, never a path. Separate multi-note exports are packaged as a zip."
    )]
    pub async fn export_notes(
        &self,
        Parameters(params): Parameters<ExportNotesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        if let Some(refusal) = self.refuse_write() {
            return refusal;
        }
        let args = to_args(&params)?;
        let Some(app) = self.bridge.app.clone() else {
            return Err(ErrorData::internal_error("no window", None));
        };
        let store = self.reader.store.clone();
        let running =
            tokio::task::spawn_blocking(move || super::native::exports::run(app, store, params));
        let result = match tokio::time::timeout(WRITE_TIMEOUT, running).await {
            Ok(Ok(Ok(None))) => {
                return to_tool_result(
                    self.bridge
                        .call("export_notes", args, self.client_of(&ctx), WRITE_TIMEOUT)
                        .await,
                )
            }
            Ok(Ok(result)) => result.map(|value| value.expect("renderer fallback handled above")),
            Ok(Err(_)) => {
                Err(json!({"code":"storage_failed","message":"Export failed","recoverable":false}))
            }
            Err(_) => Err(timeout_error()),
        };
        self.bridge.report_native(
            "export_notes",
            self.client_of(&ctx),
            super::native::request_target(&args),
            &result,
        );
        to_tool_result(result.map_err(BridgeCallError::Tool))
    }

    #[tool(
        name = "notabene_organize",
        description = "Create a course section and/or move notes into courses and sections. Every move requires the note's current updatedAt as baseUpdatedAt and is preserved as an agent version."
    )]
    pub async fn organize(
        &self,
        Parameters(params): Parameters<OrganizeParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        self.write_native(super::native::Write::Organize(params), ctx)
            .await
    }
}

#[tool_handler]
impl ServerHandler for NotaBeneMcpServer {
    fn get_info(&self) -> InitializeResult {
        let mut info = InitializeResult::new(ServerCapabilities::builder().enable_tools().build());
        info.server_info.name = "notabene".into();
        info.server_info.title = Some("NotaBene".into());
        info.server_info.version = env!("CARGO_PKG_VERSION").into();
        info.instructions = Some(
            "Read, search, and write a student's class notes in the live NotaBene app. \
             Call notabene_get_app_state first to learn which note is open. Use \
             notabene_search_notes to find material before writing anything — the query \
             syntax matches the app's own search box. When you create study material \
             (a summary, a revision sheet), file it in the right course and tag it \
             `type:summary` so it is findable later. Every write is versioned and \
             reversible by the user. Before any note-changing operation, pass \
             its current `updatedAt` as `baseUpdatedAt`; if a conflict is returned, \
             read it again before retrying. Trash is recoverable, and there is no \
             permanent-delete or empty-Trash tool, for notes or for tasks. \
             Assignments and deadlines live in tasks rather than in note text: use \
             notabene_list_tasks to see what is due, and notabene_complete_task \
             rather than a status update to finish one, because it closes subtasks \
             and rolls a repeating task forward. Attached papers and their highlights \
             are readable with notabene_list_annotations and notabene_read_attachment, \
             and a note's earlier versions with notabene_list_versions. \
             notabene_find_related lists what relates to a note, and why. \
             notabene_review_lecture compares a lecture note with its transcript and \
             proposes what was missed; it writes nothing, and applying is the student's. \
             notabene_generate_flashcards, notabene_synthesize_notes, notabene_visualize_note \
             and notabene_define run NotaBene's own study features on the student's \
             configured AI provider, at their expense — use them only when the user asked \
             for that work. Never rewrite a note wholesale unless the user asked for \
             exactly that."
                .into(),
        );
        info
    }
}

#[cfg(test)]
mod refusal_tests {
    use super::*;

    #[test]
    fn a_refusal_says_what_to_do_next() {
        let text = |payload| {
            let result = to_tool_result(Err(BridgeCallError::Tool(payload))).unwrap();
            let said = result.content[0].as_text().unwrap().text.clone();
            serde_json::from_str::<Value>(&said).unwrap()
        };
        let missing = text(json!({"code":"not_found","message":"no note Lab safety"}));
        assert!(missing["error"]["next"]
            .as_str()
            .unwrap()
            .contains("search_notes"));
        let plain = json!({"code":"invalid_input","message":"fileName is required"});
        assert_eq!(text(plain.clone())["error"], plain);
    }
}
