//! The four task tools: `create_task`, `update_task`, `complete_task` and
//! `link_task_note`.
//!
//! Rust already plans every task change (`notabene_core::task::TaskCommand`)
//! for the webview's commands; these call the same plan from the server, so
//! an agent's task and a typed one are the same row. Arguments are read as
//! the handler's Zod schemas read them (`parse_*`, held to
//! `tool-arguments.json`), and answers and errors are `runTask`'s.
use notabene_core::task::{TaskCommand, TaskError};
use notabene_core::unicode::js_trim;
use serde_json::{json, Map, Value};

use super::arguments::{too_many, Issues, Min, MAX_LIST_ITEMS};
use super::task_time::task_time;
use super::{not_found, storage_error};
use crate::db::{notes, tasks, Store};
use crate::mcp::tools::{
    CompleteTaskParams, CreateTaskParams, LinkTaskNoteParams, RecurrenceParams, UpdateTaskParams,
};

const STATUSES: [&str; 3] = ["todo", "inProgress", "done"];
const PRIORITIES: [&str; 4] = ["none", "low", "medium", "high"];
const FREQUENCIES: [&str; 3] = ["daily", "weekly", "monthly"];

/// The fields both task schemas share, read in their order into `out`.
#[allow(clippy::too_many_arguments)]
fn task_fields(
    issues: &mut Issues,
    out: &mut Map<String, Value>,
    details: Option<&String>,
    status: Option<&String>,
    priority: Option<&String>,
    course_id: Option<&Option<String>>,
    parent_id: Option<&Option<String>>,
    due_at: Option<&Option<String>>,
    remind_at: Option<&Option<String>>,
    recurrence: Option<&Option<RecurrenceParams>>,
) {
    if let Some(details) = details {
        issues.length(json!(["details"]), details, 0, Some(10_000));
        out.insert("details".into(), json!(details));
    }
    for (field, value, values) in [
        ("status", status, &STATUSES[..]),
        ("priority", priority, &PRIORITIES[..]),
    ] {
        if let Some(value) = value {
            issues.choice(json!([field]), value, values);
            out.insert(field.into(), json!(value));
        }
    }
    for (field, value) in [("courseId", course_id), ("parentId", parent_id)] {
        if let Some(value) = value {
            out.insert(field.into(), json!(value));
        }
    }
    for (field, value) in [("dueAt", due_at), ("remindAt", remind_at)] {
        match value {
            Some(Some(value)) => match task_time(value, json!([field])) {
                Ok(instant) => {
                    out.insert(field.into(), json!(instant));
                }
                Err(issue) => issues.abort(issue),
            },
            Some(None) => {
                out.insert(field.into(), Value::Null);
            }
            None => {}
        }
    }
    match recurrence {
        Some(Some(rule)) => {
            issues.choice(json!(["recurrence", "freq"]), &rule.freq, &FREQUENCIES);
            let interval = rule.interval.unwrap_or(1);
            issues.number(
                json!(["recurrence", "interval"]),
                interval,
                Min::AtLeast(1),
                Some(52),
            );
            for (index, day) in rule.weekdays.iter().enumerate() {
                issues.number(
                    json!(["recurrence", "weekdays", index]),
                    *day,
                    Min::AtLeast(0),
                    Some(6),
                );
            }
            out.insert(
                "recurrence".into(),
                json!({"freq": rule.freq, "interval": interval, "weekdays": rule.weekdays}),
            );
        }
        Some(None) => {
            out.insert("recurrence".into(), Value::Null);
        }
        None => {}
    }
}

/// `executeToolHandler`'s list bound, before any schema reads an entry.
fn bounded(lists: &[usize]) -> Result<(), Value> {
    match lists.iter().find(|count| **count > MAX_LIST_ITEMS) {
        Some(count) => Err(too_many(*count)),
        None => Ok(()),
    }
}

fn weekdays(recurrence: Option<&Option<RecurrenceParams>>) -> usize {
    recurrence
        .and_then(Option::as_ref)
        .map_or(0, |rule| rule.weekdays.len())
}

/// `CreateTaskArgs`, as Zod returns it: trimmed, times converted, defaults
/// filled.
pub(super) fn parse_create(params: &CreateTaskParams) -> Result<Value, Value> {
    bounded(&[params.note_ids.len(), weekdays(params.recurrence.as_ref())])?;
    let mut issues = Issues::default();
    let mut out = Map::new();
    let title = js_trim(&params.title);
    issues.length(json!(["title"]), title, 1, Some(500));
    out.insert("title".into(), json!(title));
    task_fields(
        &mut issues,
        &mut out,
        params.details.as_ref(),
        params.status.as_ref(),
        params.priority.as_ref(),
        params.course_id.as_ref(),
        params.parent_id.as_ref(),
        params.due_at.as_ref(),
        params.remind_at.as_ref(),
        params.recurrence.as_ref(),
    );
    // An absent list and an empty one link nothing either way.
    if !params.note_ids.is_empty() && issues.items(json!(["noteIds"]), params.note_ids.len(), 100) {
        out.insert("noteIds".into(), json!(params.note_ids));
    }
    issues.finish()?;
    Ok(Value::Object(out))
}

pub(super) fn parse_update(params: &UpdateTaskParams) -> Result<Value, Value> {
    bounded(&[weekdays(params.recurrence.as_ref())])?;
    let mut issues = Issues::default();
    let mut out = Map::new();
    issues.non_empty("taskId", &params.task_id);
    out.insert("taskId".into(), json!(params.task_id));
    if let Some(base) = &params.base_updated_at {
        issues.datetime("baseUpdatedAt", Some(base));
        out.insert("baseUpdatedAt".into(), json!(base));
    }
    if let Some(title) = &params.title {
        let title = js_trim(title);
        issues.length(json!(["title"]), title, 1, Some(500));
        out.insert("title".into(), json!(title));
    }
    // Zod's shape order: details, then the two ends, then the rest.
    if let Some(details) = &params.details {
        issues.length(json!(["details"]), details, 0, Some(10_000));
        out.insert("details".into(), json!(details));
    }
    for (field, value) in [
        ("prependDetails", &params.prepend_details),
        ("appendDetails", &params.append_details),
    ] {
        if let Some(value) = value {
            issues.length(json!([field]), value, 0, Some(10_000));
            out.insert(field.into(), json!(value));
        }
    }
    task_fields(
        &mut issues,
        &mut out,
        None,
        params.status.as_ref(),
        params.priority.as_ref(),
        params.course_id.as_ref(),
        None,
        params.due_at.as_ref(),
        params.remind_at.as_ref(),
        params.recurrence.as_ref(),
    );
    if let Some(trashed) = params.trashed {
        out.insert("trashed".into(), json!(trashed));
    }
    if issues.refinable()
        && params.details.is_some()
        && (params.prepend_details.is_some() || params.append_details.is_some())
    {
        issues.custom(
            json!([]),
            "details cannot be combined with prependDetails or appendDetails".into(),
        );
    }
    issues.finish()?;
    Ok(Value::Object(out))
}

pub(super) fn parse_complete(params: &CompleteTaskParams) -> Result<Value, Value> {
    let mut issues = Issues::default();
    issues.non_empty("taskId", &params.task_id);
    issues.datetime("baseUpdatedAt", params.base_updated_at.as_deref());
    issues.finish()?;
    let mut out = json!({"taskId": params.task_id, "done": params.done.unwrap_or(true)});
    if let Some(base) = &params.base_updated_at {
        out["baseUpdatedAt"] = json!(base);
    }
    Ok(out)
}

pub(super) fn parse_link(params: &LinkTaskNoteParams) -> Result<Value, Value> {
    let mut issues = Issues::default();
    issues.non_empty("taskId", &params.task_id);
    issues.non_empty("noteId", &params.note_id);
    issues.finish()?;
    Ok(json!({
        "taskId": params.task_id, "noteId": params.note_id,
        "linked": params.linked.unwrap_or(true),
    }))
}

/// A millisecond UTC instant, as `new Date().toISOString()` writes one.
pub(super) fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// nanoid's alphabet and length, as `newId` mints a task id.
pub(super) fn new_id() -> String {
    use rand::Rng;
    const ALPHABET: &[u8] = b"useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";
    let mut rng = rand::rng();
    (0..12)
        .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
        .collect()
}

fn task_failure(error: TaskError) -> Value {
    match error {
        TaskError::Conflict { expected, actual } => json!({
            "code":"conflict", "message":"the task changed after it was read", "recoverable":true,
            "details":{"expectedUpdatedAt":expected, "actualUpdatedAt":actual},
        }),
        TaskError::NotFound { message } => not_found(message),
        TaskError::InvalidInput { message } => {
            json!({"code":"invalid_input", "message":message, "recoverable":true})
        }
    }
}

fn run(store: &Store, command: TaskCommand) -> Result<Value, Value> {
    let plan = tasks::execute(store, command, &now())
        .map_err(storage_error)?
        .map_err(task_failure)?;
    Ok(json!(plan.task))
}

fn read_task(store: &Store, task_id: &str) -> Result<Value, Value> {
    tasks::get(store, task_id)
        .map_err(storage_error)?
        .map(|task| json!(task))
        .ok_or_else(|| not_found(format!("no task {task_id}")))
}

pub(super) fn invalid(message: String) -> Value {
    json!({"code":"invalid_input", "message":message, "recoverable":true})
}

/// `createTask(fields)`, then the plan.
pub(super) fn create(store: &Store, parsed: Value) -> Result<Value, Value> {
    let stamp = now();
    let field = |name: &str, default: Value| parsed.get(name).cloned().unwrap_or(default);
    let task = json!({
        "id": new_id(), "title": parsed["title"], "details": field("details", json!("")),
        "status": field("status", json!("todo")), "priority": field("priority", json!("none")),
        "courseId": field("courseId", Value::Null), "parentId": field("parentId", Value::Null),
        "tagIds": [], "dueAt": field("dueAt", Value::Null),
        "remindAt": field("remindAt", Value::Null), "remindedAt": null,
        "recurrence": field("recurrence", Value::Null), "completedAt": null,
        "lastCompletedAt": null, "trashedAt": null, "createdAt": stamp, "updatedAt": stamp,
        "order": 0, "importKey": null,
    });
    let task = serde_json::from_value(task).map_err(|error| invalid(error.to_string()))?;
    let note_ids = serde_json::from_value(field("noteIds", json!([])))
        .map_err(|error| invalid(error.to_string()))?;
    run(store, TaskCommand::Create { task, note_ids })
}

pub(super) fn update(store: &Store, mut parsed: Value) -> Result<Value, Value> {
    let fields = parsed
        .as_object_mut()
        .expect("parsed arguments are an object");
    let task_id = fields["taskId"].as_str().unwrap_or_default().to_owned();
    let trashed = fields.remove("trashed").and_then(|value| value.as_bool());
    let prepend = fields.remove("prependDetails");
    let append = fields.remove("appendDetails");
    let mut base = fields
        .remove("baseUpdatedAt")
        .and_then(|value| value.as_str().map(str::to_owned));
    fields.remove("taskId");

    if let Some(trashed) = trashed {
        // Whole-task moves that take subtasks with them, as in the app.
        let moved = if trashed {
            tasks::trash(
                store,
                std::slice::from_ref(&task_id),
                &crate::commands::now(),
            )
        } else {
            tasks::restore(
                store,
                std::slice::from_ref(&task_id),
                &crate::commands::now(),
            )
        };
        moved.map_err(storage_error)?;
        if fields.is_empty() && prepend.is_none() && append.is_none() {
            return read_task(store, &task_id);
        }
    }
    if prepend.is_some() || append.is_some() {
        let current = read_task(store, &task_id)?;
        let parts = [prepend, current.get("details").cloned(), append];
        let joined: Vec<&str> = parts
            .iter()
            .filter_map(|part| part.as_ref()?.as_str())
            .filter(|part| !part.is_empty())
            .collect();
        fields.insert("details".into(), json!(joined.join("\n\n")));
        // The details were read here, so the write must land on that read.
        base = base.or_else(|| current["updatedAt"].as_str().map(str::to_owned));
    }
    let patch = serde_json::from_value(Value::Object(std::mem::take(fields)))
        .map_err(|error| invalid(error.to_string()))?;
    run(
        store,
        TaskCommand::Update {
            task_id,
            base_updated_at: base,
            patch,
        },
    )
}

pub(super) fn complete(store: &Store, parsed: Value) -> Result<Value, Value> {
    run(
        store,
        TaskCommand::Complete {
            task_id: parsed["taskId"].as_str().unwrap_or_default().to_owned(),
            base_updated_at: parsed["baseUpdatedAt"].as_str().map(str::to_owned),
            done: parsed["done"].as_bool().unwrap_or(true),
        },
    )
}

pub(super) fn link(store: &Store, parsed: Value) -> Result<Value, Value> {
    let task_id = parsed["taskId"].as_str().unwrap_or_default();
    let note_id = parsed["noteId"].as_str().unwrap_or_default();
    if tasks::get(store, task_id).map_err(storage_error)?.is_none() {
        return Err(not_found(format!("no task {task_id}")));
    }
    if notes::get(store, note_id).map_err(storage_error)?.is_none() {
        return Err(not_found(format!("no note {note_id}")));
    }
    let linked = parsed["linked"].as_bool().unwrap_or(true);
    let next = tasks::edit_link(store, task_id, note_id, linked).map_err(storage_error)?;
    Ok(json!(next))
}
