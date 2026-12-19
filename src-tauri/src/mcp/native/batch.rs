//! Multi-note writes involving source text. The editor lease covers all sources.
use super::arguments::Issues;
use super::filing::{bounded, checked, fail, pairs, versioned};
use super::task_writes::{invalid, new_id, now};
use super::{not_found, storage_error};
use crate::db::{notes, Store};
use serde_json::{json, Value};

pub(super) fn parse_merge(params: &crate::mcp::tools::MergeNotesParams) -> Result<Value, Value> {
    bounded(&[params.notes.len()])?;
    let mut issues = Issues::default();
    versioned(&mut issues, "notes", &params.notes, 1);
    let fate = params.source_fate.as_deref().unwrap_or("keep");
    let mut parsed = json!({"notes":params.notes,"sourceFate":fate});
    if let Some(title) = &params.title {
        issues.length(json!(["title"]), title, 0, Some(500));
        parsed["title"] = json!(title);
    }
    issues.choice(json!(["sourceFate"]), fate, &["keep", "archive", "trash"]);
    if issues.refinable() && params.notes.len() < 2 {
        issues.custom(
            json!(["notes"]),
            "choose at least two notes to merge".into(),
        );
    }
    issues.finish()?;
    Ok(parsed)
}

pub(super) fn merge(store: &Store, run_id: Option<&str>, parsed: Value) -> Result<Value, Value> {
    use notabene_core::note::batch::{NoteBatch, NoteBatchError};
    let requested = pairs(&parsed["notes"]);
    checked(store, &requested, false)?;
    let command = NoteBatch::Merge {
        id: new_id(),
        ids: requested.iter().map(|(id, _)| id.clone()).collect(),
        bases: Some(requested.into_iter().collect()),
        title: parsed["title"].as_str().map(str::to_owned),
        untitled: parsed["untitled"].as_str().unwrap().to_owned(),
        fate: serde_json::from_value(parsed["sourceFate"].clone())
            .map_err(|e| invalid(e.to_string()))?,
        agent: true,
    };
    match notes::apply_batch(store, command, run_id, None, &now(), || {
        format!("snap_{}", new_id())
    })
    .map_err(storage_error)?
    {
        Ok(Some(note)) => Ok(json!(note)),
        Ok(None) => Err(super::failure("storage_failed", "No merged note returned")),
        Err(NoteBatchError::NotFound { note_id }) => Err(not_found(format!("no note {note_id}"))),
        Err(error @ NoteBatchError::Conflict { .. }) => Err(fail(
            "conflict",
            "a note changed after it was read",
            json!(error),
        )),
        Err(NoteBatchError::InvalidInput) => {
            Err(invalid("choose at least two notes to merge".into()))
        }
    }
}

pub(super) fn parse_links(params: &crate::mcp::tools::LinkMentionsParams) -> Result<Value, Value> {
    bounded(&[params.links.len()])?;
    let mut issues = Issues::default();
    if issues.items_between(json!(["links"]), params.links.len(), 1, 500) {
        for (i, link) in params.links.iter().enumerate() {
            issues.length(json!(["links", i, "sourceId"]), &link.source_id, 1, None);
            issues.length(json!(["links", i, "targetId"]), &link.target_id, 1, None);
            issues.utc_datetime_at(json!(["links", i, "baseUpdatedAt"]), &link.base_updated_at);
        }
    }
    issues.finish()?;
    Ok(json!(params))
}

pub(super) fn links(
    store: &Store,
    run_id: Option<&str>,
    mut parsed: Value,
) -> Result<Value, Value> {
    use notabene_core::note::batch::NoteBatchError;
    let links: Vec<notes::mentions::Link> =
        serde_json::from_value(parsed["links"].take()).map_err(|e| invalid(e.to_string()))?;
    match notes::mentions::apply(store, &links, run_id, &now(), || {
        format!("snap_{}", new_id())
    })
    .map_err(storage_error)?
    {
        Ok(report) => Ok(json!(report)),
        Err(NoteBatchError::Conflict {
            note_id,
            expected_updated_at,
            actual_updated_at,
        }) => Err(fail(
            "conflict",
            "the note changed after it was read",
            json!({"noteId":note_id,"expectedUpdatedAt":expected_updated_at,"actualUpdatedAt":actual_updated_at}),
        )),
        Err(NoteBatchError::InvalidInput) => Err(invalid("a note cannot link to itself".into())),
        Err(NoteBatchError::NotFound { note_id }) => Err(not_found(format!("no note {note_id}"))),
    }
}
