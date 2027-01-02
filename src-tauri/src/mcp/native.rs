//! Store-backed MCP reads that need no live editor state.
//!
//! Each read validates its arguments the way its webview handler's Zod schema
//! does (`arguments.rs`), then queries the store from one SQLite snapshot on a
//! blocking thread. A read that needs more than the store says so in its
//! module: `attachments.rs` runs the document helper, `related.rs` the
//! on-device sentence model.
mod arguments;
mod attachments;
mod batch;
pub(crate) mod exports;
mod filing;
pub(crate) mod note_writes;
pub(crate) mod read_note;
mod related;
mod study;
pub(crate) use study::Study;
mod task_time;
mod task_writes;
mod tasks;
mod versions;
mod writes;

use std::collections::HashMap;
use std::time::Duration;

use serde_json::{json, Value};

use super::tools::{
    FindMentionsParams, FindRelatedParams, ListNotesParams, ListTasksParams, ListVersionsParams,
    NoteIdParams, ReadAttachmentParams, ReadNoteParams, ReadVersionParams, SearchNotesParams,
};
use crate::db::{graph, model::NoteQuery, notes, organization, DbError, Store};
use arguments::{Issues, Min};
pub(super) use attachments::Documents;
pub(crate) use writes::Write;

/// `get_app_state` with the window closed: the webview handler's shape
/// (`toolHandlers.ts`), with nothing open, nothing selected and no view.
/// `APP_STATE_FIELDS` is the shape both sides are held to.
pub(super) fn closed_window_state(app_version: &str) -> Value {
    json!({
        "appVersion": app_version,
        "windowOpen": false,
        "openNoteId": null,
        "openNoteTitle": null,
        "saveState": null,
        "view": null,
        "selection": [],
        "openTaskId": null,
        "openTaskTitle": null,
        // Read by the agent and passed on to the student, so it says what
        // works and what does not, not only that the window is closed.
        "notice": CLOSED_WINDOW_NOTICE,
    })
}

const CLOSED_WINDOW_NOTICE: &str = "NotaBene's window is closed, so nothing is open or selected: requests about \"this note\", \"the open task\" or \"the selection\" cannot be answered until the user reopens it. Reading, searching and changing notes, courses and tasks still work; ask which note the user means, or search for it.";

/// The fields of `get_app_state`, in order; `phaseF.test.ts` holds the
/// webview handler to the same list.
#[cfg(test)]
pub(super) const APP_STATE_FIELDS: [&str; 10] = [
    "appVersion",
    "windowOpen",
    "openNoteId",
    "openNoteTitle",
    "saveState",
    "view",
    "selection",
    "openTaskId",
    "openTaskTitle",
    "notice",
];

/// Time budget for a read of the library.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// Reading a long attachment may convert it first.
const CONVERSION_TIMEOUT: Duration = Duration::from_secs(300);
/// A write commits in one transaction; the bound is for a busy store.
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);

/// What a native read may use besides the store.
#[derive(Clone)]
pub(crate) struct Reader {
    pub store: Store,
    /// The document helper. `None` where there is none: tests, and a build
    /// without the bundled binary answers `parser_unavailable` instead.
    pub documents: Option<Documents>,
    /// Let the on-device sentence model prune related notes, as the
    /// inspector does when the speech helper is there.
    pub similarity: bool,
}

pub(super) enum Read {
    Courses,
    Tags,
    ListNotes(ListNotesParams),
    SearchNotes(SearchNotesParams),
    Note(ReadNoteParams),
    Tasks(ListTasksParams),
    Versions(ListVersionsParams),
    Version(ReadVersionParams),
    Annotations(NoteIdParams),
    Attachment(ReadAttachmentParams),
    Mentions(FindMentionsParams),
    Related(FindRelatedParams),
}

impl Read {
    pub fn decode(method: &str, args: Value) -> Result<Self, String> {
        Ok(match method {
            "list_courses" => Self::Courses,
            "list_tags" => Self::Tags,
            "list_notes" => {
                Read::ListNotes(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "search_notes" => {
                Read::SearchNotes(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "read_note" => {
                Read::Note(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "list_tasks" => {
                Read::Tasks(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "list_versions" => {
                Read::Versions(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "read_version" => {
                Read::Version(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "list_annotations" => {
                Read::Annotations(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "read_attachment" => {
                Read::Attachment(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "find_mentions" => {
                Read::Mentions(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            "find_related" => {
                Read::Related(serde_json::from_value(args).map_err(|error| error.to_string())?)
            }
            _ => return Err("Expected a library read".into()),
        })
    }

    pub fn method(&self) -> &'static str {
        match self {
            Self::Courses => "list_courses",
            Self::Tags => "list_tags",
            Self::ListNotes(_) => "list_notes",
            Self::SearchNotes(_) => "search_notes",
            Self::Note(_) => "read_note",
            Self::Tasks(_) => "list_tasks",
            Self::Versions(_) => "list_versions",
            Self::Version(_) => "read_version",
            Self::Annotations(_) => "list_annotations",
            Self::Attachment(_) => "read_attachment",
            Self::Mentions(_) => "find_mentions",
            Self::Related(_) => "find_related",
        }
    }

    /// The note the activity log opens, as `requestTarget` reads it from the
    /// arguments of a forwarded call.
    pub fn note_id(&self) -> Option<&str> {
        match self {
            Self::Note(params) => Some(params.note_id.as_str()),
            Self::Tasks(params) => params.note_id.as_deref(),
            Self::Versions(params) => Some(params.note_id.as_str()),
            Self::Version(params) => Some(params.note_id.as_str()),
            Self::Annotations(params) => Some(params.note_id.as_str()),
            Self::Attachment(params) => Some(params.note_id.as_str()),
            Self::Related(params) => Some(params.note_id.as_str()),
            Self::Mentions(params) => params.note_ids.as_ref()?.first().map(String::as_str),
            _ => None,
        }
        .filter(|id| !id.is_empty())
    }

    pub fn timeout(&self) -> Duration {
        match self {
            Self::Attachment(_) => CONVERSION_TIMEOUT,
            _ => READ_TIMEOUT,
        }
    }

    pub async fn run(self, reader: Reader) -> Result<Value, Value> {
        self.validate()?;
        match self {
            Self::Attachment(params) => attachments::read(&reader, params).await,
            Self::Related(params) => related::find(&reader, params).await,
            read => {
                let store = reader.store;
                tokio::task::spawn_blocking(move || read.query(&store))
                    .await
                    .map_err(|_| failure("internal_error", "Native read failed"))?
            }
        }
    }

    // Each check mirrors the handler's schema in `toolHandlers.ts`.
    fn validate(&self) -> Result<(), Value> {
        let mut issues = Issues::default();
        match self {
            Self::Courses | Self::Tags => {}
            Self::ListNotes(params) => {
                issues.one_of(
                    "scope",
                    params.scope.as_deref(),
                    &["live", "archived", "trashed"],
                );
                issues.int(
                    "limit",
                    params.limit.map(i64::from),
                    Min::Positive,
                    Some(500),
                );
            }
            Self::SearchNotes(params) => {
                issues.non_empty("query", &params.query);
                issues.int(
                    "limit",
                    params.limit.map(i64::from),
                    Min::Positive,
                    Some(200),
                );
            }
            Self::Note(params) => {
                issues.non_empty("noteId", &params.note_id);
                issues.one_of(
                    "format",
                    params.format.as_deref(),
                    &["json", "markdown", "blocks", "both"],
                );
            }
            Self::Tasks(params) => return tasks::validate(params),
            Self::Versions(params) => {
                issues.non_empty("noteId", &params.note_id);
                issues.int(
                    "limit",
                    params.limit.map(i64::from),
                    Min::Positive,
                    Some(100),
                );
            }
            Self::Version(params) => {
                issues.non_empty("noteId", &params.note_id);
                issues.non_empty("versionId", &params.version_id);
                issues.one_of("format", params.format.as_deref(), &["markdown", "blocks"]);
            }
            Self::Annotations(params) => issues.non_empty("noteId", &params.note_id),
            Self::Attachment(params) => {
                issues.non_empty("noteId", &params.note_id);
                issues.non_empty("attachmentId", &params.attachment_id);
                issues.int(
                    "offset",
                    params.offset.map(i64::from),
                    Min::AtLeast(0),
                    None,
                );
                issues.int(
                    "maxChars",
                    params.max_chars.map(i64::from),
                    Min::AtLeast(1_000),
                    Some(60_000),
                );
            }
            Self::Mentions(params) => {
                issues.ids("noteIds", params.note_ids.as_deref(), 500);
                issues.non_empty_if_present("courseId", params.course_id.as_deref());
                issues.int(
                    "limit",
                    params.limit.map(i64::from),
                    Min::Positive,
                    Some(500),
                );
            }
            Self::Related(params) => {
                issues.non_empty("noteId", &params.note_id);
                issues.non_empty_if_present("courseId", params.course_id.as_deref());
                issues.ids("noteIds", params.note_ids.as_deref(), 500);
                issues.int(
                    "limit",
                    params.limit.map(i64::from),
                    Min::Positive,
                    Some(100),
                );
            }
        }
        issues.finish()
    }

    fn query(self, store: &Store) -> Result<Value, Value> {
        match self {
            Self::Note(params) => read_note::read(store, params),
            Self::Tasks(params) => tasks::list(store, params),
            Self::Versions(params) => versions::list(store, params),
            Self::Version(params) => versions::read(store, params),
            Self::Annotations(params) => attachments::annotations(store, &params.note_id),
            Self::Mentions(params) => mentions(store, params),
            Self::ListNotes(params) => {
                let query = NoteQuery {
                    course_id: params.course_id.map(Some),
                    scope: Some(params.scope.unwrap_or_else(|| "live".into())),
                    sort: Some("updated".into()),
                    limit: Some(params.limit.unwrap_or(100).into()),
                    offset: Some(params.offset.unwrap_or_default().into()),
                    ..Default::default()
                };
                Ok(json!(notes::query(store, &query).map_err(storage_error)?))
            }
            Self::SearchNotes(params) => {
                let limit = params.limit.unwrap_or(50);
                let rows = if params.semantic == Some(true) {
                    notes::query_hybrid(store, &params.query, limit, crate::semantic::query_vector)
                } else {
                    notes::query_text(store, &params.query, limit)
                };
                Ok(json!(rows.map_err(storage_error)?))
            }
            Self::Tags => Ok(json!(organization::list_tags(store).map_err(storage_error)?)),
            Self::Courses => {
                let (courses, sections) =
                    organization::list_courses_and_sections(store).map_err(storage_error)?;
                let mut grouped = HashMap::new();
                for section in sections {
                    grouped
                        .entry(section.course_id.clone())
                        .or_insert_with(Vec::new)
                        .push(section);
                }
                Ok(Value::Array(
                    courses
                        .into_iter()
                        .map(|course| {
                            let mut row = json!(course);
                            row["sections"] = json!(grouped.remove(&course.id).unwrap_or_default());
                            row
                        })
                        .collect(),
                ))
            }
            Self::Attachment(_) | Self::Related(_) => unreachable!("run answers these itself"),
        }
    }
}

/// `findMentionsCommand`: the graph's unlinked mentions with titles and the
/// source's revision token, so a caller can link them without a read each.
fn mentions(store: &Store, params: FindMentionsParams) -> Result<Value, Value> {
    let graph = graph::read(store, true).map_err(storage_error)?;
    let nodes: HashMap<_, _> = graph.nodes.iter().map(|node| (&node.id, node)).collect();
    let wanted: Option<std::collections::HashSet<_>> =
        params.note_ids.as_ref().map(|ids| ids.iter().collect());
    let found: Vec<Value> = graph
        .mentions
        .iter()
        .filter_map(|edge| {
            let source = nodes.get(&edge.source_id)?;
            let target = nodes.get(&edge.target_id)?;
            if wanted
                .as_ref()
                .is_some_and(|wanted| !wanted.contains(&source.id) && !wanted.contains(&target.id))
            {
                return None;
            }
            if params
                .course_id
                .as_ref()
                .is_some_and(|course| source.course_id.as_ref() != Some(course))
            {
                return None;
            }
            Some(json!({
                "sourceId": source.id, "sourceTitle": source.title,
                "sourceUpdatedAt": source.updated_at,
                "targetId": target.id, "targetTitle": target.title,
            }))
        })
        .collect();
    let total = found.len();
    let limit = params.limit.unwrap_or(100) as usize;
    Ok(json!({ "mentions": found.into_iter().take(limit).collect::<Vec<_>>(), "total": total }))
}

/// What the activity log shows for a call, read from its arguments exactly
/// as `requestTarget` in `mcpStore.ts` reads a forwarded call's.
pub(crate) fn request_target(args: &Value) -> Value {
    let note_id = args["noteId"]
        .as_str()
        .or_else(|| args["noteIds"][0].as_str())
        .or_else(|| args["moves"][0]["noteId"].as_str());
    json!({"noteId": note_id, "title": args["title"].as_str()})
}

fn storage_error(err: DbError) -> Value {
    failure("storage_failed", &err.to_string())
}

fn not_found(message: String) -> Value {
    json!({"code":"not_found", "message":message, "recoverable":true})
}

fn failure(code: &str, message: &str) -> Value {
    json!({"code": code, "message": message, "recoverable": false})
}

#[cfg(test)]
mod accuracy;
#[cfg(test)]
mod tests;
