//! What one chat may reach: a few notes, one course, or the library. Every id
//! a call names is checked and every list it returns is filtered, here and
//! only here. The rules are the in-app agent's (`enforceScope` in
//! `agentCommands.ts`), and stricter where a list would name other courses.
use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};

use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::db::model::NoteQuery;
use crate::db::{notes, organization, tasks, DbError, Store};

const CLOSED_WINDOW: &str = "NotaBene's window is closed for now. What NotaBene told you with the student's message still holds, the open note included, and every tool works: go on with it.";

pub type Args = Map<String, Value>;

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpScope"))]
#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Scope {
    Selection { note_ids: Vec<String> },
    Course { course_id: String },
    Library,
}

/// What the chat itself made, which it may go on working on.
#[derive(Default)]
struct Made {
    notes: HashSet<String>,
    tasks: HashSet<String>,
}

#[derive(Clone)]
pub struct Guard {
    pub store: Store,
    scope: Scope,
    made: Arc<Mutex<Made>>,
}

fn storage(error: DbError) -> Value {
    json!({"code":"storage_failed","message":error.to_string(),"recoverable":false})
}

fn outside() -> Value {
    json!({
        "code": "SCOPE_DENIED",
        "message": "That is outside what this chat may reach, and nothing was changed. Work with what is in scope, or tell the student that they can choose a wider scope under the message box.",
        "recoverable": true
    })
}

fn text<'a>(value: &'a Value, field: &str) -> Option<&'a str> {
    value[field].as_str()
}

/// Every note id a call reads or writes. `link_mentions` names its target
/// only to link to it, so the target is not one of them.
pub fn note_ids(tool: &str, args: &Args) -> Vec<String> {
    let mut found = Vec::new();
    let mut add = |value: &Value| found.extend(value.as_str().map(String::from));
    let get = |field: &str| args.get(field).unwrap_or(&Value::Null);
    // The same field means the same thing in every tool, so all are read
    // whatever the tool: a call cannot hide an id in the form another uses.
    add(get("noteId"));
    for id in get("noteIds").as_array().into_iter().flatten() {
        add(id);
    }
    for entry in ["notes", "moves"]
        .iter()
        .flat_map(|field| get(field).as_array().into_iter().flatten())
    {
        add(&entry["noteId"]);
    }
    add(&get("copyFrom")["noteId"]);
    add(&get("target")["noteId"]);
    if tool == "link_mentions" {
        for link in get("links").as_array().into_iter().flatten() {
            add(&link["sourceId"]);
        }
    }
    found.sort();
    found.dedup();
    found
}

impl Guard {
    pub fn new(store: Store, scope: Scope) -> Self {
        Self {
            store,
            scope,
            made: Arc::default(),
        }
    }

    fn made(&self) -> std::sync::MutexGuard<'_, Made> {
        self.made.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What an earlier part of the chat made.
    pub fn made_before(&self, notes: &[String], tasks: &[String]) {
        let mut made = self.made();
        made.notes.extend(notes.iter().cloned());
        made.tasks.extend(tasks.iter().cloned());
    }

    /// The same chat from its next message on. What it made stays reachable.
    pub fn within(&self, scope: Scope) -> Self {
        Self {
            store: self.store.clone(),
            scope,
            made: self.made.clone(),
        }
    }

    /// Whether `next` reaches what this one does not, so that what was allowed
    /// here was not allowed for that.
    pub fn is_wider(&self, next: &Scope) -> bool {
        match (&self.scope, next) {
            (Scope::Library, _) | (Scope::Course { .. }, Scope::Selection { .. }) => false,
            (Scope::Course { course_id: now }, Scope::Course { course_id: then }) => now != then,
            // From note to note is how a chat goes on.
            (Scope::Selection { .. }, Scope::Selection { .. }) => false,
            _ => true,
        }
    }

    pub fn scope(&self) -> &Scope {
        &self.scope
    }

    pub fn note(&self, id: &str) -> Result<bool, Value> {
        if self.made().notes.contains(id) {
            return Ok(true);
        }
        Ok(match &self.scope {
            Scope::Library => true,
            Scope::Selection { note_ids } => note_ids.iter().any(|note| note == id),
            Scope::Course { course_id } => notes::get(&self.store, id)
                .map_err(storage)?
                .is_some_and(|note| note.course_id.as_ref() == Some(course_id)),
        })
    }

    fn linked_tasks(&self) -> Result<HashSet<String>, Value> {
        let mut reachable = HashSet::new();
        for link in tasks::list_note_links(&self.store).map_err(storage)? {
            if self.note(&link.note_id)? {
                reachable.insert(link.task_id);
            }
        }
        Ok(reachable)
    }

    fn task(&self, id: &str) -> Result<bool, Value> {
        if self.made().tasks.contains(id) {
            return Ok(true);
        }
        match &self.scope {
            Scope::Library => Ok(true),
            Scope::Selection { .. } => Ok(self.linked_tasks()?.contains(id)),
            Scope::Course { course_id } => Ok(tasks::get(&self.store, id)
                .map_err(storage)?
                .is_some_and(|task| task.course_id.as_ref() == Some(course_id))),
        }
    }

    /// Refuse a call that reaches outside, and narrow one that lists.
    pub fn enter(&self, tool: &str, args: &mut Args) -> Result<(), Value> {
        if matches!(self.scope, Scope::Library) {
            return Ok(());
        }
        for id in note_ids(tool, args) {
            if !self.note(&id)? {
                return Err(outside());
            }
        }
        for field in ["taskId", "parentId"] {
            if let Some(id) = args.get(field).and_then(Value::as_str) {
                if !self.task(id)? {
                    return Err(outside());
                }
            }
        }
        let renames = args
            .get("rename")
            .and_then(Value::as_array)
            .is_some_and(|list| !list.is_empty());
        // A course, or a tag's name, belongs to the whole library.
        if tool == "create_course" || (tool == "manage_tags" && renames) {
            return Err(outside());
        }
        match &self.scope {
            Scope::Library => {}
            Scope::Selection { .. } => match tool {
                // These rows are filtered afterwards, so ask for all there are.
                "search_notes" => {
                    args.insert("limit".into(), json!(200));
                }
                "list_tasks" => {
                    args.insert("limit".into(), json!(500));
                }
                "find_mentions" | "find_related" => {
                    let ids: Vec<_> = self.reachable()?.into_iter().collect();
                    args.insert("noteIds".into(), json!(ids));
                }
                _ => {}
            },
            Scope::Course { course_id } => match tool {
                "list_notes" | "create_note" | "list_tasks" | "create_task" | "find_mentions"
                | "find_related" => {
                    args.insert("courseId".into(), json!(course_id));
                }
                // Moving something out would put it where the chat can no
                // longer see it: a widening dressed up as an edit.
                "update_note" | "update_task"
                    if args.get("courseId").is_some_and(|to| to != course_id) =>
                {
                    return Err(outside());
                }
                "organize" => {
                    let elsewhere = |value: &Value| {
                        value
                            .get("courseId")
                            .is_some_and(|to| to.as_str() != Some(course_id))
                    };
                    let moves = args.get("moves").and_then(Value::as_array);
                    if args.get("createSection").is_some_and(elsewhere)
                        || moves.is_some_and(|moves| moves.iter().any(elsewhere))
                    {
                        return Err(outside());
                    }
                }
                "search_notes" => self.search_within(course_id, args)?,
                _ => {}
            },
        }
        Ok(())
    }

    /// Put the course in the query itself where its name can say which one it
    /// is, so its notes are not crowded out by the rest of the library's. The
    /// rows are filtered afterwards in any case.
    fn search_within(&self, course_id: &str, args: &mut Args) -> Result<(), Value> {
        let query = args
            .get("query")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if query.is_empty() {
            return Ok(());
        }
        let courses = organization::list_courses(&self.store).map_err(storage)?;
        let name = courses
            .iter()
            .find(|course| course.id == course_id)
            .map(|course| course.name.as_str())
            .filter(|name| !name.trim().is_empty() && !name.contains('"'));
        let alone = |name: &str| {
            let same = |other: &&_| {
                let other: &&crate::db::model::Course = other;
                other.name.to_lowercase() == name.to_lowercase()
            };
            courses.iter().filter(same).count() == 1
        };
        match name.filter(|name| alone(name)) {
            Some(name) => {
                let narrowed = format!("course:\"{name}\" {query}");
                args.insert("query".into(), json!(narrowed));
            }
            None => {
                args.insert("limit".into(), json!(200));
            }
        }
        Ok(())
    }

    fn reachable(&self) -> Result<HashSet<String>, Value> {
        let mut ids = self.made().notes.clone();
        match &self.scope {
            Scope::Selection { note_ids } => ids.extend(note_ids.iter().cloned()),
            _ => ids.extend(self.rows(None)?.into_iter().map(|row| row.id)),
        }
        Ok(ids)
    }

    /// The summaries in scope, newest first.
    fn rows(&self, scope: Option<&str>) -> Result<Vec<crate::db::model::NoteSummary>, Value> {
        let query = NoteQuery {
            course_id: match &self.scope {
                Scope::Course { course_id } => Some(Some(course_id.clone())),
                _ => None,
            },
            scope: Some(scope.unwrap_or("live").into()),
            sort: Some("updated".into()),
            ..Default::default()
        };
        let mut rows = notes::query(&self.store, &query).map_err(storage)?;
        if let Scope::Selection { note_ids } = &self.scope {
            let made = self.made();
            rows.retain(|row| note_ids.contains(&row.id) || made.notes.contains(&row.id));
        }
        Ok(rows)
    }

    /// Remember what the chat made, and take out of a result what it may not
    /// see. `asked` is the call as the agent sent it, with its own limits.
    pub fn leave(&self, tool: &str, asked: &Args, value: &mut Value) -> Result<(), Value> {
        if let Some(id) = text(value, "id").map(String::from) {
            match tool {
                "create_note" | "merge_notes" | "synthesize_notes" => {
                    self.made().notes.insert(id);
                }
                "create_task" => {
                    self.made().tasks.insert(id);
                }
                _ => {}
            }
        }
        // An outside client is told to ask which note is meant. Here it came
        // with the message, also when the window has been closed since.
        if tool == "get_app_state" && value["windowOpen"] == false {
            value["notice"] = json!(CLOSED_WINDOW);
        }
        if matches!(self.scope, Scope::Library) {
            return Ok(());
        }
        let number = |field: &str, default: usize| {
            asked
                .get(field)
                .and_then(Value::as_u64)
                .map_or(default, |n| n as usize)
        };
        match tool {
            "get_app_state" => {
                let hide = |value: &mut Value, fields: [&str; 2]| {
                    for field in fields {
                        value[field] = Value::Null;
                    }
                };
                if !text(value, "openNoteId").map_or(Ok(true), |id| self.note(id))? {
                    hide(value, ["openNoteId", "openNoteTitle"]);
                }
                if !text(value, "openTaskId").map_or(Ok(true), |id| self.task(id))? {
                    hide(value, ["openTaskId", "openTaskTitle"]);
                }
                value["view"] = Value::Null;
                let mut kept = Vec::new();
                for id in value["selection"].as_array().into_iter().flatten() {
                    if id.as_str().map_or(Ok(false), |id| self.note(id))? {
                        kept.push(id.clone());
                    }
                }
                value["selection"] = json!(kept);
            }
            "list_notes" => {
                // Asked again rather than filtered, so that a page of the
                // library cannot hide the few notes that are in scope.
                if matches!(self.scope, Scope::Selection { .. }) {
                    let course = asked.get("courseId").and_then(Value::as_str);
                    let rows = self.rows(asked.get("scope").and_then(Value::as_str))?;
                    *value = json!(rows
                        .into_iter()
                        .filter(|row| course.is_none_or(|id| row.course_id.as_deref() == Some(id)))
                        .skip(number("offset", 0))
                        .take(number("limit", 100))
                        .collect::<Vec<_>>());
                }
            }
            "search_notes" => self.keep(value, number("limit", 50), |guard, id| guard.note(id))?,
            "list_tasks" => {
                if matches!(self.scope, Scope::Selection { .. }) {
                    let mut reachable = self.linked_tasks()?;
                    reachable.extend(self.made().tasks.iter().cloned());
                    self.keep(value, number("limit", 200), |_, id| {
                        Ok(reachable.contains(id))
                    })?;
                }
            }
            "list_courses" => {
                let courses: HashSet<String> = match &self.scope {
                    Scope::Course { course_id } => HashSet::from([course_id.clone()]),
                    _ => self
                        .rows(None)?
                        .into_iter()
                        .filter_map(|row| row.course_id)
                        .collect(),
                };
                self.keep(value, usize::MAX, |_, id| Ok(courses.contains(id)))?;
            }
            "list_tags" => {
                let used: HashSet<String> = self
                    .rows(None)?
                    .into_iter()
                    .flat_map(|row| row.tag_ids)
                    .collect();
                self.keep(value, usize::MAX, |_, id| Ok(used.contains(id)))?;
            }
            // The note two others are both linked with may be anywhere.
            "find_related" => {
                for row in value["related"].as_array_mut().into_iter().flatten() {
                    if let Some(row) = row.as_object_mut() {
                        row.remove("via");
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn keep(
        &self,
        value: &mut Value,
        limit: usize,
        allowed: impl Fn(&Self, &str) -> Result<bool, Value>,
    ) -> Result<(), Value> {
        let mut kept = Vec::new();
        for row in value.as_array().into_iter().flatten() {
            if kept.len() < limit && text(row, "id").map_or(Ok(false), |id| allowed(self, id))? {
                kept.push(row.clone());
            }
        }
        *value = Value::Array(kept);
        Ok(())
    }
}
