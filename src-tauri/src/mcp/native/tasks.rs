//! `list_tasks`: the only task read on the MCP surface.
use serde_json::{json, Value};

use super::arguments::{too_many, utc_millis, Issues, Min, MAX_LIST_ITEMS};
use super::{failure, storage_error};
use crate::db::{model::TaskQuery, tasks, Store};
use crate::mcp::tools::ListTasksParams;

const STATUSES: [&str; 3] = ["todo", "inProgress", "done"];

pub(super) fn validate(params: &ListTasksParams) -> Result<(), Value> {
    // `overBounds` refuses this before the schema reads one entry.
    if let Some(count) = params
        .status
        .as_ref()
        .map(Vec::len)
        .filter(|count| *count > MAX_LIST_ITEMS)
    {
        return Err(too_many(count));
    }
    let mut issues = Issues::default();
    issues.each_one_of("status", params.status.as_deref(), &STATUSES);
    issues.datetime("dueBefore", params.due_before.as_deref());
    issues.one_of(
        "scope",
        params.scope.as_deref(),
        &["live", "trashed", "all"],
    );
    issues.one_of(
        "sort",
        params.sort.as_deref(),
        &["due", "created", "updated", "priority", "manual"],
    );
    issues.int("limit", params.limit, Min::Positive, Some(500));
    issues.int("offset", params.offset, Min::AtLeast(0), None);
    issues.finish()
}

pub(super) fn list(store: &Store, params: ListTasksParams) -> Result<Value, Value> {
    // Zod's pattern passed it; a date chrono cannot place is refused rather
    // than silently dropped as a filter.
    let due_before = match params.due_before.as_deref() {
        Some(value) => Some(utc_millis(value).ok_or_else(|| {
            failure(
                "invalid_input",
                &format!("dueBefore {value} is not a date this library can compare"),
            )
        })?),
        None => None,
    };
    let query = TaskQuery {
        status: params.status,
        // Absent means any; `null` means unfiled, or top level.
        course_id: params.course_id,
        parent_id: params.parent_id,
        note_id: params.note_id,
        due_before,
        scope: Some(params.scope.unwrap_or_else(|| "live".into())),
        sort: Some(params.sort.unwrap_or_else(|| "due".into())),
        limit: Some(params.limit.unwrap_or(200)),
        offset: Some(params.offset.unwrap_or(0)),
        ..Default::default()
    };
    Ok(json!(tasks::list(store, &query).map_err(storage_error)?))
}
