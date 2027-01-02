//! What a card shows: the change itself, read from the call that will run.
//! A call that is malformed, or aimed at a note that has moved on, is refused
//! here, before the student is asked about something that cannot happen.
use std::collections::BTreeMap;

use notabene_core::doc::NoteDoc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::scope::{note_ids, Args};
use crate::db::{notes, organization, tasks, DbError, Store};
use crate::mcp::native::{exports, note_writes, read_note, Study, Write};

/// Past this many pairs of blocks, a change is shown as one block of text.
const LARGEST_COMPARISON: usize = 4_000_000;

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpNamed"))]
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Named {
    pub id: String,
    pub title: String,
}

/// Blocks that give way to others, as Markdown, from block `at` of the note.
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpHunk"))]
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Hunk {
    pub at: usize,
    pub before: Vec<String>,
    pub after: Vec<String>,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpPreview"))]
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    /// Every note the call names, with its title now.
    pub notes: Vec<Named>,
    pub task: Option<Named>,
    /// The course things are filed in, when the call says.
    pub courses: Vec<Named>,
    pub hunks: Vec<Hunk>,
    /// The call, for the disclosure.
    pub arguments: Value,
}

fn storage(error: DbError) -> Value {
    json!({"code":"storage_failed","message":error.to_string(),"recoverable":false})
}

fn invalid(message: String) -> Value {
    json!({"code":"invalid_input","message":message,"recoverable":true})
}

/// The call's arguments as its handler reads them, or its refusal.
fn parse(tool: &str, args: &Args) -> Result<Value, Value> {
    let args = Value::Object(args.clone());
    if tool == "export_notes" {
        let params = serde_json::from_value(args).map_err(|error| invalid(error.to_string()))?;
        exports::filename(&params)?;
        return exports::parse(&params);
    }
    if let Ok(study) = Study::decode(tool, args.clone()) {
        return study.parse();
    }
    Write::decode(tool, args, String::new())
        .map_err(invalid)?
        .parse()
}

/// The revision each note was at when the agent read it.
fn bases(args: &Args) -> BTreeMap<&str, &str> {
    let whole = args.iter().filter(|(key, _)| {
        ["notes", "moves", "links", "copyFrom", "target"].contains(&key.as_str())
    });
    let mut entries: Vec<&Value> = whole
        .flat_map(|(_, value)| match value {
            Value::Array(list) => list.iter().collect(),
            value => vec![value],
        })
        .collect();
    let own = json!({"noteId": args.get("noteId"), "baseUpdatedAt": args.get("baseUpdatedAt")});
    let mut found = BTreeMap::new();
    for entry in entries.drain(..) {
        let id = entry["noteId"].as_str().or(entry["sourceId"].as_str());
        if let (Some(id), Some(base)) = (id, entry["baseUpdatedAt"].as_str()) {
            found.insert(id, base);
        }
    }
    if own["noteId"].is_string() {
        if let (Some(Value::String(id)), Some(Value::String(base))) =
            (args.get("noteId"), args.get("baseUpdatedAt"))
        {
            found.insert(id, base);
        }
    }
    found
}

fn markdown(doc: &Value) -> Result<Vec<String>, Value> {
    let doc = NoteDoc::from_value(doc.clone()).map_err(|error| invalid(error.to_string()))?;
    let blocks = read_note::blocks(doc);
    Ok(blocks
        .as_array()
        .into_iter()
        .flatten()
        .map(|block| block["markdown"].as_str().unwrap_or_default().to_owned())
        .collect())
}

/// The runs of blocks that differ, in order.
fn compare(before: &[String], after: &[String]) -> Vec<Hunk> {
    let head = before
        .iter()
        .zip(after)
        .take_while(|(old, new)| old == new)
        .count();
    let tail = before[head..]
        .iter()
        .rev()
        .zip(after[head..].iter().rev())
        .take_while(|(old, new)| old == new)
        .count();
    let (old, new) = (
        &before[head..before.len() - tail],
        &after[head..after.len() - tail],
    );
    if old.is_empty() && new.is_empty() {
        return Vec::new();
    }
    let whole = || {
        vec![Hunk {
            at: head,
            before: old.to_vec(),
            after: new.to_vec(),
        }]
    };
    if old.len() * new.len() > LARGEST_COMPARISON {
        return whole();
    }
    // Longest common run of unchanged blocks, from the end back.
    let width = new.len() + 1;
    let mut best = vec![0u32; (old.len() + 1) * width];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            best[i * width + j] = if old[i] == new[j] {
                best[(i + 1) * width + j + 1] + 1
            } else {
                best[(i + 1) * width + j].max(best[i * width + j + 1])
            };
        }
    }
    let mut hunks: Vec<Hunk> = Vec::new();
    let (mut i, mut j, mut open) = (0, 0, false);
    while i < old.len() || j < new.len() {
        if i < old.len() && j < new.len() && old[i] == new[j] {
            (i, j, open) = (i + 1, j + 1, false);
            continue;
        }
        if !open {
            hunks.push(Hunk {
                at: head + i,
                before: Vec::new(),
                after: Vec::new(),
            });
            open = true;
        }
        let hunk = hunks.last_mut().expect("a hunk was just opened");
        let drops = i < old.len()
            && (j == new.len() || best[(i + 1) * width + j] >= best[i * width + j + 1]);
        if drops {
            hunk.before.push(old[i].clone());
            i += 1;
        } else {
            hunk.after.push(new[j].clone());
            j += 1;
        }
    }
    hunks
}

/// A section of another course would say where the note goes and be wrong, or
/// name a place this chat does not reach.
fn in_its_course(store: &Store, args: &Args, now: Option<String>) -> Result<(), Value> {
    let Some(section) = args.get("sectionId").and_then(Value::as_str) else {
        return Ok(());
    };
    let course = match args.get("courseId") {
        Some(course) => course.as_str().map(String::from),
        None => now,
    };
    let known = match course {
        Some(course) => organization::list_sections(store, &course).map_err(storage)?,
        None => Vec::new(),
    };
    if known.iter().any(|row| row.id == section) {
        return Ok(());
    }
    Err(json!({
        "code": "not_found", "recoverable": true,
        "message": format!("no section {section} in that course, and nothing was changed. list_courses gives the sections of each course."),
    }))
}

/// Read what the call would change. `read` gives the text the agent was shown
/// at a revision, for the note the student is typing in: its edit is moved
/// onto the newest text by the editor, so an older revision is not a conflict
/// there. `held` says which note that is.
pub fn preview(
    store: &Store,
    tool: &str,
    args: &mut Args,
    held: impl Fn(&str) -> bool,
    read: impl Fn(&str, &str) -> Option<Value>,
) -> Result<Preview, Value> {
    let mut parsed = parse(tool, args)?;
    let mut shown = Preview {
        arguments: Value::Object(args.clone()),
        ..Default::default()
    };

    let revisions = bases(args);
    let mut edited: Option<Value> = None;
    let mut within: Option<String> = None;
    for id in note_ids(tool, args) {
        let note = notes::get(store, &id).map_err(storage)?.ok_or_else(
            || json!({"code":"not_found","message":format!("no note {id}"),"recoverable":true}),
        )?;
        let base = revisions.get(id.as_str()).copied();
        let mut doc = note.doc;
        if let Some(base) = base.filter(|base| *base != note.updated_at) {
            let known = held(&id).then(|| read(&id, base)).flatten();
            doc = known.ok_or_else(|| {
                json!({
                    "code": "conflict", "recoverable": true,
                    "message": "The note changed after it was read, and nothing was changed. Read it again before retrying.",
                    "details": {"noteId": id, "expectedUpdatedAt": base, "actualUpdatedAt": note.updated_at},
                })
            })?;
        }
        if tool == "update_note" {
            edited = Some(doc);
            within = note.course_id;
        }
        shown.notes.push(Named {
            id,
            title: note.title,
        });
    }

    if let Some(id) = args.get("taskId").and_then(Value::as_str) {
        let task = tasks::get(store, id).map_err(storage)?.ok_or_else(
            || json!({"code":"not_found","message":format!("no task {id}"),"recoverable":true}),
        )?;
        shown.task = Some(Named {
            id: task.id,
            title: task.title,
        });
        // Unlike a note's, a task's revision is optional. Without one, what is
        // approved could land on a task that changed while the card was open.
        if matches!(tool, "update_task" | "complete_task") && !args.contains_key("baseUpdatedAt") {
            args.insert("baseUpdatedAt".into(), json!(task.updated_at));
        }
    }

    if matches!(tool, "create_note" | "update_note") {
        in_its_course(store, args, within)?;
    }

    let mut courses: Vec<&str> = Vec::new();
    let nested = |field: &str| args.get(field).unwrap_or(&Value::Null);
    courses.extend(nested("courseId").as_str());
    courses.extend(nested("createSection")["courseId"].as_str());
    for step in nested("moves").as_array().into_iter().flatten() {
        courses.extend(step["courseId"].as_str());
    }
    courses.sort_unstable();
    courses.dedup();
    if !courses.is_empty() {
        shown.courses = organization::list_courses(store)
            .map_err(storage)?
            .into_iter()
            .filter(|course| courses.contains(&course.id.as_str()))
            .map(|course| Named {
                id: course.id,
                title: course.name,
            })
            .collect();
    }

    if let Some(doc) = edited {
        if let Some(next) = note_writes::next_doc(&doc, &parsed)? {
            shown.hunks = compare(&markdown(&doc)?, &markdown(&next)?);
        }
    } else if tool == "create_note" {
        // A copy shows what is added to it. The source is among the notes.
        let empty = json!({"type":"doc","content":[]});
        if let Some(fields) = parsed.as_object_mut() {
            fields.remove("copyFrom");
        }
        if let Some(next) = note_writes::next_doc(&empty, &parsed)? {
            shown.hunks = compare(&[], &markdown(&next)?);
        }
    }
    Ok(shown)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(text: &str) -> Vec<String> {
        text.chars().map(String::from).collect()
    }

    fn told(before: &str, after: &str) -> Vec<(usize, String, String)> {
        compare(&list(before), &list(after))
            .into_iter()
            .map(|hunk| (hunk.at, hunk.before.concat(), hunk.after.concat()))
            .collect()
    }

    #[test]
    fn a_comparison_names_only_the_blocks_that_change() {
        assert!(told("abc", "abc").is_empty());
        assert_eq!(told("abc", "abXc"), [(2, "".into(), "X".into())]);
        assert_eq!(told("abc", "ac"), [(1, "b".into(), "".into())]);
        assert_eq!(
            told("abcdef", "aXcdeY"),
            [(1, "b".into(), "X".into()), (5, "f".into(), "Y".into())]
        );
        assert_eq!(told("", "ab"), [(0, "".into(), "ab".into())]);
    }
}
