//! Reconcile external PDF highlights in file order. A locally edited highlight
//! belongs to the reader. A locally deleted key stays dismissed, but a key
//! absent from the source can come back with a later copy.
use crate::library::{PdfAnnotation, PdfAnnotationRect};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
pub struct ForeignAnnotation {
    key: String,
    page: i64,
    rects: Vec<PdfAnnotationRect>,
    text: String,
    comment: String,
    color: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationMerge {
    annotations: Vec<PdfAnnotation>,
    imported_annotation_keys: Vec<String>,
    added: usize,
    updated: usize,
    removed: usize,
    kept: usize,
    dismissed: usize,
    changed: bool,
}

pub fn merge<E>(
    current: Vec<PdfAnnotation>,
    keys: Vec<String>,
    foreign: Vec<ForeignAnnotation>,
    now: &str,
    mut mint: impl FnMut() -> Result<String, E>,
) -> Result<AnnotationMerge, E> {
    let mut result = AnnotationMerge::default();
    let mut incoming = HashMap::new();
    for entry in &foreign {
        incoming.entry(entry.key.as_str()).or_insert(entry);
    }
    let mut known: HashSet<_> = keys.iter().cloned().collect();
    let mut held = HashSet::new();
    for mut item in current {
        if let Some(key) = item.external_key.as_deref().filter(|key| !key.is_empty()) {
            held.insert(key.to_owned());
            if item.origin == "pdf" {
                let source = incoming.get(key);
                if item
                    .imported_at
                    .as_ref()
                    .is_some_and(|at| item.updated_at > *at)
                {
                    if source.is_none_or(|s| s.text != item.text || s.comment != item.comment) {
                        result.kept += 1;
                    }
                } else if let Some(s) = source {
                    if s.page != item.page
                        || s.rects != item.rects
                        || s.text != item.text
                        || s.comment != item.comment
                        || s.color != item.color
                    {
                        result.updated += 1;
                        item.page = s.page;
                        item.rects = s.rects.clone();
                        item.text = s.text.clone();
                        item.comment = s.comment.clone();
                        item.color = s.color.clone();
                        item.updated_at = now.into();
                        item.imported_at = Some(now.into());
                    }
                } else {
                    result.removed += 1;
                    known.remove(key);
                    continue;
                }
            }
        }
        result.annotations.push(item);
    }
    drop(incoming);
    let mut seen = HashSet::new();
    for key in &keys {
        if known.contains(key) && seen.insert(key.clone()) {
            result.imported_annotation_keys.push(key.clone());
        }
    }
    for s in foreign {
        if !seen.insert(s.key.clone()) {
            if !held.contains(&s.key) && known.remove(&s.key) {
                result.dismissed += 1;
            }
            continue;
        }
        result.imported_annotation_keys.push(s.key.clone());
        if held.contains(&s.key) {
            continue;
        }
        result.added += 1;
        result.annotations.push(PdfAnnotation {
            id: mint()?,
            origin: "pdf".into(),
            external_key: Some(s.key),
            page: s.page,
            rects: s.rects,
            text: s.text,
            comment: s.comment,
            color: s.color,
            created_at: now.into(),
            updated_at: now.into(),
            imported_at: Some(now.into()),
        });
    }
    result.changed = result.added + result.updated + result.removed > 0
        || keys.len() != result.imported_annotation_keys.len();
    Ok(result)
}
