//! Cross-writer commands. The store supplies current rows inside its write
//! transaction. The browser passes the same inputs to the WASM build.
use crate::library::{Recurrence, Task};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct CalendarRow {
    id: String,
    existing_id: Option<String>,
    unchanged: bool,
    completed: bool,
    import_key: String,
    title: String,
    details: String,
    due_at: String,
    remind_at: Option<String>,
    recurrence: Option<Recurrence>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct ManualLinks {
    pub task_id: String,
    pub note_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum TaskBatch {
    Calendar {
        rows: Vec<CalendarRow>,
        course_id: Option<String>,
    },
    UndoRun {
        before: Vec<Task>,
        links: Vec<ManualLinks>,
        created: Vec<String>,
    },
}

#[derive(Default, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct CalendarSummary {
    pub created: usize,
    pub updated: usize,
    pub unchanged: usize,
}

#[derive(Default, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct TaskBatchPlan {
    pub tasks: Vec<Task>,
    pub links: Vec<ManualLinks>,
    pub trash: Vec<String>,
    pub summary: CalendarSummary,
}

impl TaskBatch {
    pub fn inputs(&self) -> Vec<&str> {
        match self {
            Self::Calendar { rows, .. } => rows
                .iter()
                .filter(|r| !r.unchanged)
                .map(|r| r.existing_id.as_deref().unwrap_or(&r.id))
                .collect(),
            Self::UndoRun { created, .. } => created.iter().map(String::as_str).collect(),
        }
    }

    pub fn plan(self, tasks: Vec<Task>, now: &str) -> Result<TaskBatchPlan, String> {
        let mut current: HashMap<_, _> = tasks.into_iter().map(|t| (t.id.clone(), t)).collect();
        let mut plan = TaskBatchPlan::default();
        match self {
            Self::UndoRun {
                before,
                links,
                created,
            } => {
                // Restore complete journal rows, including the original timestamps.
                plan.tasks = before;
                plan.links = links;
                plan.trash = created
                    .into_iter()
                    .filter(|id| current.get(id).is_some_and(|t| t.trashed_at.is_none()))
                    .collect();
            }
            Self::Calendar { rows, course_id } => {
                let mut seen = HashSet::new();
                for row in rows {
                    if row.unchanged {
                        plan.summary.unchanged += 1;
                        continue;
                    }
                    let id = row.existing_id.as_ref().unwrap_or(&row.id);
                    if !seen.insert(id.clone()) {
                        return Err("duplicate calendar task".into());
                    }
                    let mut task = if row.existing_id.is_some() {
                        let task = current.remove(id).ok_or("calendar task disappeared")?;
                        plan.summary.updated += 1;
                        task
                    } else {
                        if current.contains_key(id) {
                            return Err("calendar task id collision".into());
                        }
                        plan.summary.created += 1;
                        Task {
                            id: row.id,
                            title: String::new(),
                            details: String::new(),
                            status: if row.completed { "done" } else { "todo" }.into(),
                            priority: "none".into(),
                            course_id: course_id.clone(),
                            parent_id: None,
                            tag_ids: vec![],
                            due_at: None,
                            remind_at: None,
                            reminded_at: None,
                            recurrence: None,
                            completed_at: row.completed.then(|| now.into()),
                            last_completed_at: None,
                            trashed_at: None,
                            created_at: now.into(),
                            updated_at: now.into(),
                            order: 0,
                            import_key: None,
                        }
                    };
                    // A calendar owns the schedule, never local filing or completion.
                    task.title = row.title;
                    task.details = row.details;
                    task.due_at = Some(row.due_at);
                    if task.remind_at != row.remind_at {
                        task.reminded_at = None;
                    }
                    task.remind_at = row.remind_at;
                    task.recurrence = row.recurrence.filter(|_| task.parent_id.is_none());
                    task.import_key.get_or_insert(row.import_key);
                    task.updated_at = now.into();
                    plan.tasks.push(task);
                }
            }
        }
        Ok(plan)
    }
}

use crate::library::{Attachment, CourseTerm, NoteTemplate, SavedSearch};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum RecordCommand {
    SaveSearch {
        id: String,
        name: String,
        query: String,
    },
    SaveTemplate {
        id: String,
        name: String,
        course_id: Option<String>,
        title_pattern: Option<String>,
        #[cfg_attr(feature = "bindings", ts(type = "unknown"))]
        doc: serde_json::Value,
        tag_ids: Option<Vec<String>>,
    },
    SetTerm {
        id: String,
        course_id: String,
        term: String,
        status: String,
        source: String,
    },
    Attach {
        id: String,
        note_id: String,
        asset_id: String,
        name: String,
        source: Option<Attachment>,
        url: Option<String>,
        fetched: bool,
    },
    RefreshLink {
        id: String,
        previous_asset: String,
        asset_id: String,
        name: String,
        url: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum RecordResult {
    Search(SavedSearch),
    Template(NoteTemplate),
    Term(CourseTerm),
    Unchanged(CourseTerm),
    Attachment(Attachment),
}

impl RecordCommand {
    pub fn plan(
        self,
        terms: Vec<CourseTerm>,
        current: Option<Attachment>,
        now: &str,
    ) -> Result<RecordResult, String> {
        use RecordResult::*;
        Ok(match self {
            Self::SaveSearch { id, name, query } => Search(SavedSearch {
                id,
                name: name.trim().into(),
                query,
                created_at: now.into(),
            }),
            Self::SaveTemplate {
                id,
                name,
                course_id,
                title_pattern,
                doc,
                tag_ids,
            } => {
                crate::doc::NoteDoc::from_value(doc.clone()).map_err(|e| e.to_string())?;
                Template(NoteTemplate {
                    id,
                    name: name.trim().into(),
                    course_id,
                    title_pattern: title_pattern.unwrap_or_default(),
                    doc,
                    tag_ids: tag_ids.unwrap_or_default(),
                })
            }
            Self::SetTerm {
                id,
                course_id,
                term,
                status,
                source,
            } => {
                let key = crate::vocabulary::fold_key(&term);
                let mut row = CourseTerm {
                    id,
                    course_id,
                    term,
                    status,
                    source,
                    created_at: now.into(),
                };
                if let Some(old) = terms.into_iter().find(|t| {
                    t.course_id == row.course_id && crate::vocabulary::fold_key(&t.term) == key
                }) {
                    if old.term == row.term && old.status == row.status {
                        return Ok(Unchanged(old));
                    }
                    row.id = old.id;
                    row.created_at = old.created_at;
                }
                Term(row)
            }
            Self::Attach {
                id,
                note_id,
                asset_id,
                name,
                source,
                url,
                fetched,
            } => {
                if id.is_empty() || note_id.is_empty() || asset_id.is_empty() || name.is_empty() {
                    return Err("invalid attachment".into());
                }
                let mut file =
                    crate::attachments::attach(id, note_id, asset_id, name, now.into(), source);
                if url.is_some() {
                    file.url = url;
                    file.fetched_at = fetched.then(|| now.into());
                }
                Attachment(file)
            }
            Self::RefreshLink {
                id,
                previous_asset,
                asset_id,
                name,
                url,
            } => {
                let mut file = current
                    .filter(|a| a.id == id && a.asset_id == previous_asset && a.url.is_some())
                    .ok_or("link changed during refresh")?;
                file.asset_id = asset_id;
                file.name = name;
                file.url = Some(url);
                file.fetched_at = Some(now.into());
                // A new snapshot no longer has the old text's anchors.
                file.annotations.clear();
                file.imported_annotation_keys.clear();
                Attachment(file)
            }
        })
    }
}

/// Compute a selection patch against the revision the caller read. An
/// unchanged member needs neither a new timestamp nor a history entry.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum Filing {
    File {
        course_id: Option<String>,
        #[serde(default, deserialize_with = "crate::present")]
        #[cfg_attr(feature = "bindings", ts(optional))]
        section_id: Option<Option<String>>,
    },
    Tag {
        tag_id: String,
        add: bool,
    },
    Archive {
        archived: bool,
    },
}

impl Filing {
    pub fn patch(
        &self,
        course: Option<String>,
        section: Option<String>,
        mut tags: Vec<String>,
        archived: bool,
    ) -> Option<serde_json::Value> {
        use serde_json::json;
        match self {
            Self::File {
                course_id,
                section_id,
            } => {
                let target = section_id.as_ref().cloned().unwrap_or_else(|| {
                    if course_id == &course {
                        section.clone()
                    } else {
                        None
                    }
                });
                (course_id != &course || target != section)
                    .then(|| json!({"courseId":course_id,"sectionId":target}))
            }
            Self::Tag { tag_id, add } => {
                if tags.contains(tag_id) == *add {
                    return None;
                }
                if *add {
                    tags.push(tag_id.clone())
                } else {
                    tags.retain(|t| t != tag_id);
                }
                Some(json!({"tagIds":tags}))
            }
            Self::Archive { archived: target } => {
                (*target != archived).then(|| json!({"archived":target}))
            }
        }
    }
}

#[derive(Deserialize)]
pub struct RewriteBlock {
    index: usize,
    action: String,
    node: Option<serde_json::Value>,
}

/// Addresses refer to the original blocks. Inserting a fragment cannot shift
/// later replacements. Preserve document-level settings on every rewrite.
pub fn rewrite(
    mut doc: serde_json::Value,
    blocks: Vec<RewriteBlock>,
    accepted: HashSet<usize>,
) -> Result<serde_json::Value, String> {
    fn append(out: &mut Vec<serde_json::Value>, node: Option<serde_json::Value>) {
        if let Some(mut node) = node {
            if node["type"] == "nb-fragment" {
                if let Some(children) = node["content"].as_array_mut() {
                    out.append(children);
                }
            } else {
                out.push(node);
            }
        }
    }
    let content = doc["content"]
        .as_array_mut()
        .ok_or("missing document blocks")?;
    let mut edits: HashMap<usize, Vec<RewriteBlock>> = HashMap::new();
    for (pos, block) in blocks.into_iter().enumerate() {
        if accepted.contains(&pos) {
            edits.entry(block.index).or_default().push(block);
        }
    }
    for (index, original) in std::mem::take(content).into_iter().enumerate() {
        let mut replacement = None;
        let mut removed = false;
        for edit in edits.remove(&index).unwrap_or_default() {
            match edit.action.as_str() {
                "insert" => append(content, edit.node),
                "replace" if replacement.is_none() => replacement = Some(edit.node),
                "remove" => removed = true,
                _ => {}
            }
        }
        if let Some(node) = replacement {
            append(content, node)
        } else if !removed {
            content.push(original);
        }
    }
    if content.is_empty() {
        content.push(serde_json::json!({"type":"paragraph"}));
    }
    Ok(doc)
}
