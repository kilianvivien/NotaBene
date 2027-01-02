//! `find_related`: everything the Links tab shows about a note, in one read,
//! each row with its reason. Nothing is written or sent to a provider.
use std::collections::HashSet;

use serde_json::{json, Value};

use super::{failure, not_found, storage_error, Reader};
use crate::db::related;
use crate::mcp::tools::FindRelatedParams;

pub(super) async fn find(reader: &Reader, params: FindRelatedParams) -> Result<Value, Value> {
    let store = reader.store.clone();
    let note_id = params.note_id.clone();
    let read = tokio::task::spawn_blocking(move || related::read(&store, &note_id))
        .await
        .map_err(|_| failure("internal_error", "Native read failed"))?
        .map_err(storage_error)?
        .ok_or_else(|| not_found(format!("no note {}", params.note_id)))?;

    // The inspector's own pass: a local model may prune weak alternatives but
    // never invents a reason. Unavailable or failing, the lexical list stands.
    let scores = if reader.similarity && read.related.len() > 1 {
        crate::commands::score_related(reader.store.clone(), read.excerpts.clone())
            .await
            .ok()
    } else {
        None
    };
    let close = if reader.similarity {
        let (store, id) = (reader.store.clone(), read.note_id.clone());
        let close = tokio::task::spawn_blocking(move || crate::semantic::close_to(&store, &id));
        close.await.unwrap_or_default()
    } else {
        vec![]
    };
    let (note_id, title) = (read.note_id.clone(), read.title.clone());
    let (links, suggested) = read.finish(scores.as_deref(), close);

    let mut seen: HashSet<String> = HashSet::from([note_id.clone()]);
    let mut rows: Vec<(Option<String>, Value)> = Vec::new();
    for row in links {
        seen.insert(row.note_id.clone());
        rows.push((
            row.course_id.clone(),
            json!({"noteId": row.note_id, "title": row.title, "courseId": row.course_id,
                "reason": row.reason.as_str()}),
        ));
    }
    for row in suggested {
        if !seen.insert(row.note_id.clone()) {
            continue;
        }
        let mut value =
            json!({"noteId": row.note_id, "title": row.title, "courseId": row.course_id});
        match row.via {
            Some(via) => {
                value["reason"] = json!("linked_via");
                value["via"] = json!(via);
            }
            None if row.close => value["reason"] = json!("close_in_meaning"),
            None => {
                value["reason"] = json!("shares_terms");
                value["terms"] = json!(row.terms);
            }
        }
        rows.push((row.course_id, value));
    }

    // A course- or selection-scoped run sees only its own notes.
    let wanted: Option<HashSet<&String>> = params.note_ids.as_ref().map(|ids| ids.iter().collect());
    let kept: Vec<Value> = rows
        .into_iter()
        .filter(|(course, row)| {
            params
                .course_id
                .as_ref()
                .is_none_or(|id| course.as_ref() == Some(id))
                && wanted.as_ref().is_none_or(|wanted| {
                    row["noteId"]
                        .as_str()
                        .is_some_and(|id| wanted.contains(&id.to_string()))
                })
        })
        .map(|(_, row)| row)
        .collect();
    let total = kept.len();
    let limit = params.limit.unwrap_or(30) as usize;
    Ok(json!({
        "noteId": note_id, "title": title,
        "related": kept.into_iter().take(limit).collect::<Vec<_>>(), "total": total,
    }))
}
