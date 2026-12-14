//! Task transitions shared by the native transaction and the memory adapter.
//! The caller supplies the clock. Calendar arithmetic uses local wall time.
use crate::library::{Recurrence, Task};
use chrono::{DateTime, Datelike, Days, Local, Months, SecondsFormat, TimeZone, Utc};
use serde::{Deserialize, Serialize};

fn instant(value: &str) -> Result<DateTime<Utc>, String> {
    DateTime::parse_from_rfc3339(value)
        .map(|d| d.to_utc())
        .map_err(|_| format!("RECURRENCE_INVALID_DATE: {value}"))
}
fn iso(date: DateTime<Utc>) -> String {
    date.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn anchor(rule: &mut Recurrence, due: Option<&str>, reset: bool) {
    if rule.freq == "monthly" && (reset || rule.month_day.is_none()) {
        if let Some(date) = due.and_then(|s| instant(s).ok()) {
            rule.month_day = Some(date.with_timezone(&Local).day().into());
        }
    }
}

fn next(from: DateTime<Utc>, rule: &Recurrence) -> Option<DateTime<Utc>> {
    let local = from.with_timezone(&Local).naive_local();
    let interval = rule.interval.clamp(1, 52);
    let date = match rule.freq.as_str() {
        "monthly" => {
            let first = local
                .with_day(1)?
                .checked_add_months(Months::new(interval as u32))?;
            let day = rule.month_day.unwrap_or(local.day().into()).clamp(1, 31) as u32;
            (1..=day).rev().find_map(|day| first.with_day(day))?
        }
        "daily" => local.checked_add_days(Days::new(interval as u64))?,
        "weekly" => {
            let today = i64::from(local.weekday().num_days_from_sunday());
            let days = rule
                .weekdays
                .iter()
                .copied()
                .filter(|d| (0..=6).contains(d))
                .map(|d| {
                    if d > today {
                        d - today
                    } else {
                        7 * interval + d - today
                    }
                })
                .min()
                .unwrap_or(7 * interval);
            local.checked_add_days(Days::new(days as u64))?
        }
        _ => return None,
    };
    // Match Date's earlier choice at a fold. In a spring gap use the offset
    // before the jump, moving the missing time forward by the gap.
    let candidate = Local.from_local_datetime(&date).earliest();
    if let Some(value) = candidate {
        if value
            .with_timezone(&Utc)
            .with_timezone(&Local)
            .naive_local()
            == date
        {
            return Some(value.to_utc());
        }
    }
    let previous = Local
        .from_local_datetime(&date.checked_sub_days(Days::new(1))?)
        .earliest()?;
    Some(
        date.and_local_timezone(*previous.offset())
            .single()?
            .to_utc(),
    )
}

pub fn occurrence(from: &str, rule: &Recurrence, now: Option<&str>) -> Result<String, String> {
    let mut date = instant(from)?;
    let cutoff = now.map(instant).transpose()?;
    for _ in 0..=500 {
        date = next(date, rule).ok_or("RECURRENCE_INVALID_DATE")?;
        if cutoff.is_none_or(|now| date > now) {
            break;
        }
    }
    Ok(iso(date))
}

pub fn reminder(at: Option<&str>, old: Option<&str>, due: &str) -> Result<Option<String>, String> {
    match (at, old) {
        (Some(at), Some(old)) => instant(due)?
            .checked_add_signed(instant(at)? - instant(old)?)
            .map(iso)
            .map(Some)
            .ok_or_else(|| "RECURRENCE_INVALID_DATE".into()),
        _ => Ok(at.map(str::to_owned)),
    }
}

// Absence preserves a property. A JSON null explicitly clears it.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS), ts(optional_fields))]
pub struct TaskPatch {
    pub title: Option<String>,
    pub details: Option<String>,
    pub priority: Option<String>,
    pub status: Option<String>,
    pub tag_ids: Option<Vec<String>>,
    pub order: Option<i64>,
    #[serde(default, deserialize_with = "present")]
    pub course_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub parent_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub due_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub remind_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub reminded_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub recurrence: Option<Option<Recurrence>>,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum TaskCommand {
    Create {
        task: Task,
        note_ids: Vec<String>,
    },
    Update {
        task_id: String,
        base_updated_at: Option<String>,
        patch: TaskPatch,
    },
    Complete {
        task_id: String,
        base_updated_at: Option<String>,
        done: bool,
    },
}

#[derive(Debug, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct TaskPlan {
    pub task: Task,
    pub children: Vec<Task>,
}
#[derive(Debug, Serialize)]
#[serde(tag = "code", rename_all = "snake_case")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum TaskError {
    NotFound { message: String },
    InvalidInput { message: String },
    Conflict { expected: String, actual: String },
}
fn invalid(message: impl Into<String>) -> TaskError {
    TaskError::InvalidInput {
        message: message.into(),
    }
}
fn missing(id: &str) -> TaskError {
    TaskError::NotFound {
        message: format!("no task {id}"),
    }
}
fn complete(task: &mut Task, done: bool, now: &str) {
    task.status = if done { "done" } else { "todo" }.into();
    task.completed_at = done.then(|| now.into());
    if done {
        task.last_completed_at = Some(now.into());
    }
    task.updated_at = now.into();
}

impl TaskCommand {
    pub fn id(&self) -> &str {
        match self {
            Self::Create { task, .. } => &task.id,
            Self::Update { task_id, .. } | Self::Complete { task_id, .. } => task_id,
        }
    }
    pub fn parent(&self) -> Option<&str> {
        match self {
            Self::Create { task, .. } => task.parent_id.as_deref(),
            Self::Update { patch, .. } => patch.parent_id.as_ref()?.as_deref(),
            _ => None,
        }
    }
    pub fn plan(
        self,
        current: Option<Task>,
        parent: Option<Task>,
        children: Vec<Task>,
        now: &str,
    ) -> Result<TaskPlan, TaskError> {
        if let Some(id) = self.parent() {
            if id == self.id() {
                return Err(invalid("a task cannot be its own parent"));
            }
            let parent = parent.filter(|t| t.id == id).ok_or_else(|| missing(id))?;
            if parent.parent_id.is_some() {
                return Err(invalid("a subtask cannot have subtasks of its own"));
            }
            if !children.is_empty() {
                return Err(invalid("a task with subtasks cannot become one"));
            }
        }
        let mut cascade = Vec::new();
        let mut task = match self {
            Self::Create { mut task, .. } => {
                if current.is_some() {
                    return Err(invalid("task already exists"));
                }
                if let Some(rule) = task.recurrence.as_mut() {
                    anchor(rule, task.due_at.as_deref(), false)
                }
                task
            }
            Self::Update {
                task_id,
                base_updated_at,
                patch,
            } => {
                let mut t = checked(current, &task_id, base_updated_at)?;
                let reset = patch.due_at.is_some() || patch.recurrence.is_some();
                if let Some(status) = patch.status {
                    if status != t.status {
                        t.completed_at = (status == "done").then(|| now.into());
                    }
                    t.status = status;
                }
                if let Some(at) = patch.remind_at {
                    if at != t.remind_at {
                        t.reminded_at = None;
                    }
                    t.remind_at = at;
                }
                macro_rules! apply { ($($field:ident),*)=>{$(if let Some(value)=patch.$field { t.$field=value; })*}; }
                apply!(
                    title,
                    details,
                    priority,
                    course_id,
                    parent_id,
                    tag_ids,
                    due_at,
                    reminded_at,
                    recurrence,
                    order
                );
                if let Some(rule) = t.recurrence.as_mut() {
                    anchor(rule, t.due_at.as_deref(), reset)
                }
                t
            }
            Self::Complete {
                task_id,
                base_updated_at,
                done,
            } => {
                let mut t = checked(current, &task_id, base_updated_at)?;
                if let Some(rule) = t.recurrence.as_mut().filter(|_| done) {
                    anchor(rule, t.due_at.as_deref(), false);
                    let due = occurrence(t.due_at.as_deref().unwrap_or(now), rule, Some(now))
                        .map_err(invalid)?;
                    t.remind_at = reminder(t.remind_at.as_deref(), t.due_at.as_deref(), &due)
                        .map_err(invalid)?;
                    t.due_at = Some(due);
                    t.reminded_at = None;
                    t.status = "todo".into();
                    t.completed_at = None;
                    t.last_completed_at = Some(now.into());
                } else {
                    complete(&mut t, done, now);
                    if t.parent_id.is_none() {
                        for mut child in children {
                            if child.trashed_at.is_none() && (child.status == "done") != done {
                                complete(&mut child, done, now);
                                cascade.push(child);
                            }
                        }
                    }
                }
                t
            }
        };
        if task.parent_id.is_some() && task.recurrence.is_some() {
            return Err(invalid("only a top-level task can repeat"));
        }
        if task.id.is_empty()
            || task.title.trim().is_empty()
            || task.title.encode_utf16().count() > 500
            || task.details.encode_utf16().count() > 10000
            || task.order < 0
            || !matches!(task.status.as_str(), "todo" | "done" | "inProgress")
            || !matches!(task.priority.as_str(), "low" | "medium" | "high" | "none")
            || task.recurrence.as_ref().is_some_and(|r| {
                !matches!(r.freq.as_str(), "daily" | "weekly" | "monthly")
                    || !(1..=52).contains(&r.interval)
                    || r.weekdays.iter().any(|d| !(0..=6).contains(d))
                    || r.month_day.is_some_and(|d| !(1..=31).contains(&d))
            })
        {
            return Err(invalid("invalid task input"));
        }
        task.updated_at = now.into();
        Ok(TaskPlan {
            task,
            children: cascade,
        })
    }
}
fn checked(task: Option<Task>, id: &str, base: Option<String>) -> Result<Task, TaskError> {
    let task = task.filter(|t| t.id == id).ok_or_else(|| missing(id))?;
    if let Some(expected) = base {
        if expected != task.updated_at {
            return Err(TaskError::Conflict {
                expected,
                actual: task.updated_at,
            });
        }
    }
    Ok(task)
}

pub fn edit_links(mut manual: Vec<String>, note_id: &str, linked: bool) -> Vec<String> {
    if !linked {
        manual.retain(|id| id != note_id);
    } else if !manual.iter().any(|id| id == note_id) {
        manual.push(note_id.to_owned());
    }
    manual
}

/// SQLite narrows candidates with its reminder index. The in-memory host
/// supplies the whole collection. Both stamp exactly the same eligible rows.
pub fn reminders(mut tasks: Vec<Task>, now: &str, claim: bool) -> Vec<Task> {
    tasks.retain(|t| {
        t.remind_at.as_deref().is_some_and(|date| date <= now)
            && t.reminded_at.is_none()
            && t.status != "done"
            && t.trashed_at.is_none()
    });
    tasks.sort_by(|a, b| a.remind_at.cmp(&b.remind_at));
    if claim {
        for t in &mut tasks {
            t.reminded_at = Some(now.to_owned());
            t.updated_at = now.to_owned();
        }
    }
    tasks
}
