//! Plan every change against the same ordered set of durable rows. Hosts
//! commit only complete plans, including any required pre-edit snapshots.
use super::{History, NewNote, NoteEdit, NotePatch};
use crate::{js, library::Note, unicode::js_trim};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum MergeFate {
    Keep,
    Archive,
    Trash,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct ReimportUpdate {
    pub note_id: String,
    pub base_updated_at: String,
    pub import_key: String,
    #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
    pub doc: Value,
    pub tag_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum NoteBatch {
    Merge {
        id: String,
        ids: Vec<String>,
        bases: Option<HashMap<String, String>>,
        title: Option<String>,
        untitled: String,
        fate: MergeFate,
        agent: bool,
    },
    Reimport {
        updates: Vec<ReimportUpdate>,
    },
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "code",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum NoteBatchError {
    InvalidInput,
    NotFound {
        note_id: String,
    },
    Conflict {
        note_id: String,
        expected_updated_at: String,
        actual_updated_at: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceChange {
    pub id: String,
    pub archived: bool,
    pub trashed_at: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Default, Serialize)]
pub struct BatchPlan {
    pub created: Option<Note>,
    pub sources: Vec<SourceChange>,
    pub updates: Vec<Note>,
    pub cause: Option<&'static str>,
}

fn demote(node: &mut Value) {
    if node["type"] == "heading" && (node["attrs"].is_null() || node["attrs"].is_object()) {
        let level = node["attrs"]
            .get("level")
            .filter(|v| !v.is_null())
            .map(js::to_number)
            .filter(|n| n.is_finite())
            .unwrap_or(1.0);
        node["attrs"]["level"] = js::number_value((level + 1.0).min(6.0));
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        children.iter_mut().for_each(demote);
    }
}

fn check(note: &Note, expected: &str) -> Result<(), NoteBatchError> {
    if note.trashed_at.is_some() || note.updated_at != expected {
        return Err(NoteBatchError::Conflict {
            note_id: note.id.clone(),
            expected_updated_at: expected.into(),
            actual_updated_at: note.updated_at.clone(),
        });
    }
    Ok(())
}

impl NoteBatch {
    pub fn ids(&self) -> Vec<&str> {
        match self {
            Self::Merge { ids, .. } => ids.iter().map(String::as_str).collect(),
            Self::Reimport { updates } => updates.iter().map(|u| u.note_id.as_str()).collect(),
        }
    }

    pub fn plan(self, rows: Vec<Option<Note>>, now: &str) -> Result<BatchPlan, NoteBatchError> {
        use NoteBatchError::InvalidInput;
        let ids = self.ids();
        if ids.is_empty()
            || ids.len() != rows.len()
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err(InvalidInput);
        }
        let notes = ids
            .into_iter()
            .zip(rows)
            .map(|(id, row)| {
                row.filter(|n| n.id == id)
                    .ok_or_else(|| NoteBatchError::NotFound { note_id: id.into() })
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut plan = BatchPlan::default();
        match self {
            Self::Merge {
                id,
                bases,
                title,
                untitled,
                fate,
                agent,
                ..
            } => {
                if notes.len() < 2 {
                    return Err(InvalidInput);
                }
                let first = &notes[0];
                let course_id = first
                    .course_id
                    .clone()
                    .filter(|_| notes.iter().all(|n| n.course_id == first.course_id));
                let section_id = first.section_id.clone().filter(|_| {
                    course_id.is_some() && notes.iter().all(|n| n.section_id == first.section_id)
                });
                let title = title
                    .as_deref()
                    .map(js_trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(if first.title.is_empty() {
                        &untitled
                    } else {
                        &first.title
                    })
                    .to_owned();
                let mut tags = Vec::new();
                let mut seen = HashSet::new();
                let mut content = Vec::new();
                for mut note in notes {
                    let expected = match &bases {
                        Some(tokens) => tokens.get(&note.id).ok_or(InvalidInput)?,
                        None => &note.updated_at,
                    };
                    check(&note, expected)?;
                    for tag in &note.tag_ids {
                        if seen.insert(tag.clone()) {
                            tags.push(tag.clone());
                        }
                    }
                    if !content.is_empty() {
                        content.push(json!({"type":"horizontalRule"}));
                    }
                    let heading = js_trim(&note.title);
                    let heading = if heading.is_empty() {
                        &untitled
                    } else {
                        heading
                    };
                    content.push(json!({"type":"heading","attrs":{"level":1},"content":[{"type":"text","text":heading}]}));
                    if note.doc["type"] != "doc" {
                        return Err(InvalidInput);
                    }
                    if let Some(items) = note.doc.get_mut("content") {
                        let nodes = items.as_array_mut().ok_or(InvalidInput)?;
                        nodes.iter_mut().for_each(demote);
                        content.append(nodes);
                    }
                    match fate {
                        MergeFate::Keep => continue,
                        MergeFate::Trash => note.trashed_at = Some(now.into()),
                        MergeFate::Archive if note.archived => continue,
                        MergeFate::Archive => {
                            note.archived = true;
                            note.updated_at = super::next_revision(&note.updated_at, now)
                                .map_err(|_| InvalidInput)?;
                            if agent {
                                plan.cause = Some("agent");
                            }
                        }
                    }
                    plan.sources.push(SourceChange {
                        id: note.id,
                        archived: note.archived,
                        trashed_at: note.trashed_at,
                        updated_at: note.updated_at,
                    });
                }
                let merged = NewNote {
                    id,
                    title: Some(title),
                    course_id,
                    section_id,
                    tag_ids: Some(tags),
                    doc: Some(json!({"type":"doc", "content":content})),
                    ..Default::default()
                };
                plan.created = Some(merged.build(now).map_err(|_| InvalidInput)?);
            }
            Self::Reimport { updates } => {
                plan.cause = Some("import");
                for (note, update) in notes.into_iter().zip(updates) {
                    check(&note, &update.base_updated_at)?;
                    if note.import_key.as_deref() != Some(&update.import_key) {
                        return Err(InvalidInput);
                    }
                    let mut tags = note.tag_ids.clone();
                    let mut seen: HashSet<_> = tags.iter().cloned().collect();
                    tags.extend(
                        update
                            .tag_ids
                            .into_iter()
                            .filter(|tag| seen.insert(tag.clone())),
                    );
                    let edit = NoteEdit {
                        note_id: update.note_id,
                        base_updated_at: update.base_updated_at,
                        patch: NotePatch {
                            doc: Some(update.doc),
                            tag_ids: Some(tags),
                            ..Default::default()
                        },
                        history: History::User {
                            cause: Some("import".into()),
                        },
                        run_id: None,
                    };
                    let mut updated = edit
                        .plan(note, now)
                        .map_err(|_| InvalidInput)?
                        .ok_or(InvalidInput)?
                        .note;
                    updated.imported_at = Some(updated.updated_at.clone());
                    plan.updates.push(updated);
                }
            }
        }
        Ok(plan)
    }
}
