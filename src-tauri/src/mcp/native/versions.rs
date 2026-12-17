//! `list_versions` and `read_version`: a note's saved versions. Read-only;
//! restoring one is the student's action.
use notabene_core::{doc::NoteDoc, markdown::doc_to_markdown};
use serde_json::{json, Value};

use super::{failure, not_found, read_note::blocks, storage_error};
use crate::db::{notes, Store};
use crate::mcp::tools::{ListVersionsParams, ReadVersionParams};

pub(super) fn list(store: &Store, params: ListVersionsParams) -> Result<Value, Value> {
    let limit = params.limit.unwrap_or(30);
    let page = notes::versions(store, &params.note_id, limit.into())
        .map_err(storage_error)?
        .ok_or_else(|| not_found(format!("no note {}", params.note_id)))?;
    let versions: Vec<Value> = page
        .versions
        .into_iter()
        .map(|version| {
            json!({
                "versionId": version.id, "title": version.title, "cause": version.cause,
                "savedAt": version.created_at, "agentRunId": version.run_id,
            })
        })
        .collect();
    Ok(json!({
        "noteId": params.note_id,
        "currentUpdatedAt": page.updated_at,
        "versions": versions,
        "omitted": (page.total - versions.len() as i64).max(0),
    }))
}

pub(super) fn read(store: &Store, params: ReadVersionParams) -> Result<Value, Value> {
    let missing = || not_found(format!("no snapshot {}", params.version_id));
    let version = notes::get_snapshot(store, &params.version_id)
        .map_err(storage_error)?
        .ok_or_else(missing)?;
    // The scope check runs on `noteId`, so a version must belong to it: an
    // id from another note must not read past the check.
    if version.note_id != params.note_id {
        return Err(missing());
    }
    let doc = NoteDoc::from_value(version.doc)
        .map_err(|error| failure("storage_failed", &error.to_string()))?;
    let mut result = json!({
        "versionId": version.id, "noteId": version.note_id, "title": version.title,
        "cause": version.cause, "savedAt": version.created_at,
    });
    if params.format.as_deref() == Some("blocks") {
        result["blocks"] = blocks(doc);
    } else {
        result["markdown"] = Value::String(doc_to_markdown(&doc));
    }
    Ok(result)
}
