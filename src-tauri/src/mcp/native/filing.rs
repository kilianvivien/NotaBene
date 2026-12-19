//! The six organisation tools: `trash_notes`, `restore_notes`,
//! `archive_notes`, `manage_tags`, `create_course` and `organize`.
//!
//! None of them touches a note's text, so they need nothing from the editor:
//! a note open in the window adopts what changed when the store's change
//! notice reaches it (`reconcileOpenNote`), and its next save lands on the
//! new revision (`docs/m3-coediting.md` §7). Arguments are read as the
//! handlers' Zod schemas read them (`parse_*`, held to `tool-arguments.json`);
//! answers and errors are the commands' (`bulkCommands`, `organizationCommands`).
use std::collections::HashMap;

use notabene_core::command::Filing;
use notabene_core::library::Note;
use notabene_core::note::{History, NoteEdit, NoteSelection, SelectionPlan};
use notabene_core::organization::OrganizationCommand;
use notabene_core::unicode::js_trim;
use serde_json::{json, Value};

use super::arguments::{too_many, Issues, MAX_LIST_ITEMS};
use super::task_writes::{invalid, new_id, now};
use super::{not_found, storage_error};
use crate::db::{notes, organization, Store};
use crate::mcp::tools::{
    ArchiveNotesParams, CreateCourseParams, ManageTagsParams, OrganizeParams, VersionedNoteParams,
    VersionedNotesParams,
};

/// `COURSE_COLORS` in `src/lib/schema/defaults.ts`: a course created without
/// a colour takes the next one.
pub(super) const COURSE_COLORS: [&str; 8] = [
    "#007aff", "#ff375f", "#ff9f0a", "#30d158", "#bf5af2", "#64d2ff", "#ff6482", "#ffd60a",
];
/// `TAG_NAMESPACES` in `src/lib/schema/schema.ts`.
pub(super) const TAG_NAMESPACES: [&str; 7] = [
    "topic", "prof", "semester", "exam", "type", "author", "source",
];
pub(super) const DEFAULT_TAG_COLOR: &str = "#9b5c2f";

pub(super) fn bounded(lists: &[usize]) -> Result<(), Value> {
    match lists.iter().find(|count| **count > MAX_LIST_ITEMS) {
        Some(count) => Err(too_many(*count)),
        None => Ok(()),
    }
}

/// `z.array(VersionedNoteArgs).min(min).max(500)` at `field`.
pub(super) fn versioned(
    issues: &mut Issues,
    field: &str,
    notes: &[VersionedNoteParams],
    min: usize,
) {
    if !issues.items_between(json!([field]), notes.len(), min, 500) {
        return;
    }
    for (index, note) in notes.iter().enumerate() {
        issues.length(json!([field, index, "noteId"]), &note.note_id, 1, None);
        issues.utc_datetime_at(
            json!([field, index, "baseUpdatedAt"]),
            &note.base_updated_at,
        );
    }
}

pub(super) fn parse_versioned(params: &VersionedNotesParams) -> Result<Value, Value> {
    bounded(&[params.notes.len()])?;
    let mut issues = Issues::default();
    versioned(&mut issues, "notes", &params.notes, 1);
    issues.finish()?;
    Ok(json!({"notes": params.notes}))
}

pub(super) fn parse_archive(params: &ArchiveNotesParams) -> Result<Value, Value> {
    bounded(&[params.notes.len()])?;
    let mut issues = Issues::default();
    versioned(&mut issues, "notes", &params.notes, 1);
    issues.finish()?;
    Ok(json!({"notes": params.notes, "archived": params.archived.unwrap_or(true)}))
}

pub(super) fn parse_tags(params: &ManageTagsParams) -> Result<Value, Value> {
    let listed = params.notes.as_ref().map_or(0, Vec::len);
    bounded(&[
        listed,
        params.add.len(),
        params.remove.len(),
        params.rename.len(),
    ])?;
    let mut issues = Issues::default();
    let mut out = serde_json::Map::new();
    if let Some(note_id) = &params.note_id {
        issues.non_empty("noteId", note_id);
        out.insert("noteId".into(), json!(note_id));
    }
    if let Some(base) = &params.base_updated_at {
        issues.utc_datetime_at(json!(["baseUpdatedAt"]), base);
        out.insert("baseUpdatedAt".into(), json!(base));
    }
    if let Some(notes) = &params.notes {
        versioned(&mut issues, "notes", notes, 0);
        out.insert("notes".into(), json!(notes));
    }
    out.insert("add".into(), json!(params.add));
    out.insert("remove".into(), json!(params.remove));
    let mut renames = Vec::with_capacity(params.rename.len());
    for (index, rename) in params.rename.iter().enumerate() {
        issues.length(json!(["rename", index, "tagId"]), &rename.tag_id, 1, None);
        let name = js_trim(&rename.name);
        issues.length(json!(["rename", index, "name"]), name, 1, Some(100));
        issues.choice_or_null(
            json!(["rename", index, "namespace"]),
            &rename.namespace,
            &TAG_NAMESPACES,
        );
        // Models repeat the namespace in the name (`topic:topic:…`).
        let prefix = match &rename.namespace {
            Value::String(namespace) => format!("{namespace}:"),
            _ => "null:".to_owned(),
        };
        let bare = name
            .strip_prefix(prefix.as_str())
            .map(js_trim)
            .filter(|bare| !bare.is_empty())
            .unwrap_or(name);
        renames.push(json!({"tagId": rename.tag_id, "name": bare, "namespace": rename.namespace}));
    }
    out.insert("rename".into(), Value::Array(renames));
    if issues.refinable() {
        let single = params.note_id.is_some() && params.base_updated_at.is_some();
        let targets = single || listed > 0;
        let fine = if !params.add.is_empty() || !params.remove.is_empty() {
            targets
        } else {
            !params.rename.is_empty()
        };
        if !fine {
            issues.custom(
                json!([]),
                "nothing to change, or no notes to change: add or remove tags on notes [{noteId, baseUpdatedAt}] from a read, list or search (or noteId with baseUpdatedAt), or rename [{tagId, name, namespace}]; only a rename may omit the notes".into(),
            );
        }
    }
    issues.finish()?;
    Ok(Value::Object(out))
}

pub(super) fn parse_course(params: &CreateCourseParams) -> Result<Value, Value> {
    let mut issues = Issues::default();
    let mut out = json!({"name": params.name});
    issues.length(json!(["name"]), &params.name, 1, Some(200));
    for (field, value, max) in [
        ("professor", &params.professor, 200),
        ("semester", &params.semester, 100),
    ] {
        if let Some(value) = value {
            issues.length(json!([field]), value, 0, Some(max));
            out[field] = json!(value);
        }
    }
    issues.finish()?;
    Ok(out)
}

pub(super) fn parse_organize(params: &OrganizeParams) -> Result<Value, Value> {
    bounded(&[params.moves.len()])?;
    let mut issues = Issues::default();
    let mut out = serde_json::Map::new();
    if let Some(create) = &params.create_section {
        issues.length(
            json!(["createSection", "courseId"]),
            &create.course_id,
            1,
            None,
        );
        let name = js_trim(&create.name);
        issues.length(json!(["createSection", "name"]), name, 1, Some(200));
        out.insert(
            "createSection".into(),
            json!({"courseId": create.course_id, "name": name}),
        );
    }
    if issues.items(json!(["moves"]), params.moves.len(), 500) {
        for (index, step) in params.moves.iter().enumerate() {
            issues.length(json!(["moves", index, "noteId"]), &step.note_id, 1, None);
            issues.utc_datetime_at(
                json!(["moves", index, "baseUpdatedAt"]),
                &step.base_updated_at,
            );
            issues.string_or_null(json!(["moves", index, "courseId"]), &step.course_id);
            issues.string_or_null(json!(["moves", index, "sectionId"]), &step.section_id);
        }
    }
    out.insert("moves".into(), json!(params.moves));
    if issues.refinable() && params.create_section.is_none() && params.moves.is_empty() {
        issues.custom(
            json!([]),
            "createSection or at least one move is required".into(),
        );
    }
    issues.finish()?;
    Ok(Value::Object(out))
}

pub(super) fn fail(code: &str, message: impl Into<String>, details: Value) -> Value {
    json!({"code": code, "message": message.into(), "recoverable": true, "details": details})
}

/// `{noteId, baseUpdatedAt}` pairs from parsed arguments.
pub(super) fn pairs(list: &Value) -> Vec<(String, String)> {
    list.as_array()
        .map(|notes| {
            notes
                .iter()
                .map(|note| {
                    let field = |name: &str| note[name].as_str().unwrap_or_default().to_owned();
                    (field("noteId"), field("baseUpdatedAt"))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `validateVersionedNotes`: every note exists, is the revision the agent
/// read, and is where the tool expects it, before anything is written.
pub(super) fn checked(
    store: &Store,
    requested: &[(String, String)],
    trashed: bool,
) -> Result<Vec<Note>, Value> {
    let mut seen = std::collections::HashSet::new();
    if !requested.iter().all(|(id, _)| seen.insert(id)) {
        return Err(invalid("each note may appear only once".into()));
    }
    let mut found = Vec::with_capacity(requested.len());
    for (id, base) in requested {
        let note = notes::get(store, id)
            .map_err(storage_error)?
            .ok_or_else(|| not_found(format!("no note {id}")))?;
        if &note.updated_at != base {
            return Err(fail(
                "conflict",
                "the note changed after it was read",
                json!({"noteId": note.id, "expectedUpdatedAt": base, "actualUpdatedAt": note.updated_at}),
            ));
        }
        if note.trashed_at.is_some() != trashed {
            let message = if trashed {
                "a note is not in Trash"
            } else {
                "a note is already in Trash"
            };
            return Err(fail("invalid_input", message, json!({"noteId": note.id})));
        }
        found.push(note);
    }
    Ok(found)
}

/// One agent version per note, as `updateNoteCommand` writes it.
pub(super) fn edit(
    store: &Store,
    run_id: Option<&str>,
    note_id: &str,
    base: &str,
    patch: Value,
) -> Result<Note, Value> {
    let patch = serde_json::from_value(patch).map_err(|error| invalid(error.to_string()))?;
    let edited = notes::edit(
        store,
        NoteEdit {
            note_id: note_id.to_owned(),
            base_updated_at: base.to_owned(),
            patch,
            history: History::Agent { cause: None },
            run_id: run_id.map(str::to_owned),
        },
        &format!("snap_{}", new_id()),
        &crate::commands::now(),
    )
    .map_err(storage_error)?;
    match edited {
        Some(note) => Ok(note),
        None => {
            let actual = notes::get(store, note_id)
                .map_err(storage_error)?
                .map(|note| note.updated_at);
            Err(fail(
                "conflict",
                "the note changed after it was read",
                json!({"expectedUpdatedAt": base, "actualUpdatedAt": actual}),
            ))
        }
    }
}

/// `trash_notes` and `restore_notes`: Trash is a move, never a deletion.
pub(super) fn trash(store: &Store, parsed: Value, trashed: bool) -> Result<Value, Value> {
    let requested = pairs(&parsed["notes"]);
    checked(store, &requested, !trashed)?;
    let bases: HashMap<String, String> = requested.iter().cloned().collect();
    let command = NoteSelection::Trash {
        ids: requested.into_iter().map(|(id, _)| id).collect(),
        trashed,
        bases: Some(bases),
    };
    match notes::apply_selection(store, &command, &now()).map_err(storage_error)? {
        SelectionPlan::Apply { changes } => Ok(json!({"changed": changes.len(), "failed": []})),
        SelectionPlan::Missing { note_id } => Err(not_found(format!("no note {note_id}"))),
        SelectionPlan::Invalid { note_id } => Err(fail(
            "invalid_input",
            "Check the information and try again.",
            json!({"noteId": note_id}),
        )),
        SelectionPlan::Conflict {
            note_id,
            expected_updated_at,
            actual_updated_at,
        } => Err(fail(
            "conflict",
            "a note changed after it was read",
            json!({"noteId": note_id, "expectedUpdatedAt": expected_updated_at, "actualUpdatedAt": actual_updated_at}),
        )),
    }
}

/// `archiveNotesCommand`: a note already where it was asked to go is left
/// alone, and one that fails is reported without stopping the rest.
pub(super) fn archive(store: &Store, run_id: Option<&str>, parsed: Value) -> Result<Value, Value> {
    let archived = parsed["archived"].as_bool().unwrap_or(true);
    let found = checked(store, &pairs(&parsed["notes"]), false)?;
    let filing = Filing::Archive { archived };
    let (mut changed, mut failed) = (0, Vec::new());
    for note in found {
        let Some(patch) = filing.patch(
            note.course_id.clone(),
            note.section_id.clone(),
            note.tag_ids.clone(),
            note.archived,
        ) else {
            continue;
        };
        match edit(store, run_id, &note.id, &note.updated_at, patch) {
            Ok(_) => changed += 1,
            Err(error) => failed.push(json!({"noteId": note.id, "message": error["message"]})),
        }
    }
    Ok(json!({"changed": changed, "failed": failed}))
}

pub(super) fn organize_command(
    store: &Store,
    command: Value,
) -> Result<notabene_core::organization::OrganizationPlan, Value> {
    let command: OrganizationCommand =
        serde_json::from_value(command).map_err(|error| invalid(error.to_string()))?;
    organization::execute(store, command, &now()).map_err(storage_error)
}

/// `ensureTagCommand`'s input: `namespace:name`, or a plain name.
pub(super) fn tag_input(raw: &str) -> Result<(Option<&str>, &str), Value> {
    let (namespace, name) = match raw.split_once(':') {
        Some((namespace, name)) => (Some(namespace), name),
        None => (None, raw),
    };
    let mut issues = Issues::default();
    issues.length(json!(["name"]), name, 1, Some(100));
    if let Some(namespace) = namespace {
        issues.choice(json!(["namespace"]), namespace, &TAG_NAMESPACES);
    }
    issues.finish().map_err(|error| {
        fail(
            "invalid_input",
            "invalid tag input",
            error["details"].clone(),
        )
    })?;
    Ok((namespace, name))
}

pub(super) fn tags(store: &Store, run_id: Option<&str>, parsed: Value) -> Result<Value, Value> {
    let single = parsed.get("notes").is_none();
    let targets = match (&parsed.get("noteId"), &parsed.get("baseUpdatedAt")) {
        _ if !single => pairs(&parsed["notes"]),
        (Some(id), Some(base)) => vec![(
            id.as_str().unwrap_or_default().to_owned(),
            base.as_str().unwrap_or_default().to_owned(),
        )],
        _ => Vec::new(),
    };
    // Every note is checked before any is written: a stale token in the
    // tenth note must not leave the first nine tagged.
    let found = checked(store, &targets, false)?;

    // Tags are created and renamed once for the whole call.
    let mut added = Vec::new();
    for raw in parsed["add"].as_array().into_iter().flatten() {
        let (namespace, name) = tag_input(raw.as_str().unwrap_or_default())?;
        let plan = organize_command(
            store,
            json!({"kind": "ensureTags", "tags": [{
                "id": new_id(), "namespace": namespace, "name": name, "color": DEFAULT_TAG_COLOR,
            }]}),
        )?;
        added.extend(plan.resolved.into_iter().map(|tag| tag.id));
    }
    let existing = organization::list_tags(store).map_err(storage_error)?;
    for rename in parsed["rename"].as_array().into_iter().flatten() {
        let id = rename["tagId"].as_str().unwrap_or_default();
        let mut tag = existing
            .iter()
            .find(|tag| tag.id == id)
            .cloned()
            .ok_or_else(|| not_found(format!("no tag {id}")))?;
        tag.name = rename["name"].as_str().unwrap_or_default().to_owned();
        tag.namespace = rename["namespace"].as_str().map(str::to_owned);
        organize_command(store, json!({"kind": "updateTag", "tag": tag}))?;
    }

    let removed: Vec<&str> = parsed["remove"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut updated = Vec::with_capacity(found.len());
    for note in found {
        let mut tag_ids = note.tag_ids.clone();
        for id in &added {
            if !tag_ids.contains(id) {
                tag_ids.push(id.clone());
            }
        }
        tag_ids.retain(|id| !removed.contains(&id.as_str()));
        updated.push(edit(
            store,
            run_id,
            &note.id,
            &note.updated_at,
            json!({"tagIds": tag_ids}),
        )?);
    }
    // The single-note form answers with the note, as it always has.
    match updated.first() {
        Some(note) if single => Ok(json!(note)),
        _ => Ok(json!({"changed": updated.len()})),
    }
}

/// `createCourseCommand` with what `create_course` takes: colour from the
/// palette, the default icon, no timetable.
pub(super) fn course(store: &Store, parsed: Value) -> Result<Value, Value> {
    let stamp = now();
    let mut course = json!({
        "id": new_id(), "name": parsed["name"], "color": COURSE_COLORS[0], "icon": "📘",
        "meetings": [], "lectureRecording": "ask", "lectureNotify": false,
        "order": 0, "archived": false, "createdAt": stamp, "updatedAt": stamp,
    });
    for field in ["professor", "semester"] {
        if let Some(value) = parsed.get(field) {
            course[field] = value.clone();
        }
    }
    let plan = organize_command(
        store,
        json!({"kind": "createCourse", "course": course, "palette": COURSE_COLORS}),
    )?;
    plan.courses
        .into_iter()
        .next()
        .map(|course| json!(course))
        .ok_or_else(|| super::failure("storage_failed", "the course was not created"))
}

/// `refersToNewSection`: `"new"`, or the new section's own name, which is
/// what models write unprompted.
fn refers_to_new_section(section_id: &str, name: &str) -> bool {
    let said = js_trim(section_id).to_lowercase();
    said == "new" || said == js_trim(name).to_lowercase()
}

/// `organizeNotesCommand`: every move is checked before the first write, so
/// a stale request fails whole instead of moving half a study set.
pub(super) fn organize(store: &Store, run_id: Option<&str>, parsed: Value) -> Result<Value, Value> {
    let create = parsed.get("createSection");
    let create_course = create.and_then(|create| create["courseId"].as_str());
    let create_name = create
        .and_then(|create| create["name"].as_str())
        .unwrap_or_default();
    let courses = organization::list_courses(store).map_err(storage_error)?;
    let known = |id: &str| courses.iter().any(|course| course.id == id);
    if let Some(course_id) = create_course.filter(|id| !known(id)) {
        return Err(not_found(format!("no course {course_id}")));
    }

    let mut prepared = Vec::new();
    for step in parsed["moves"].as_array().into_iter().flatten() {
        let note_id = step["noteId"].as_str().unwrap_or_default();
        let base = step["baseUpdatedAt"].as_str().unwrap_or_default();
        let note = notes::get(store, note_id)
            .map_err(storage_error)?
            .ok_or_else(|| not_found(format!("no note {note_id}")))?;
        if note.updated_at != base {
            return Err(fail(
                "conflict",
                "a note changed after it was read",
                json!({"noteId": note.id, "expectedUpdatedAt": base, "actualUpdatedAt": note.updated_at}),
            ));
        }
        let course_id = step["courseId"].as_str();
        if let Some(course_id) = course_id.filter(|id| !known(id)) {
            return Err(not_found(format!("no course {course_id}")));
        }
        let mut into_new = false;
        // An empty string is no section, as `if (move.sectionId)` reads it.
        if let Some(section_id) = step["sectionId"].as_str().filter(|id| !id.is_empty()) {
            let Some(course_id) = course_id else {
                return Err(fail(
                    "invalid_input",
                    "a section requires a course",
                    json!({"noteId": note.id, "sectionId": section_id}),
                ));
            };
            let sections = organization::list_sections(store, course_id).map_err(storage_error)?;
            if !sections.iter().any(|section| section.id == section_id) {
                into_new = create_course == Some(course_id)
                    && refers_to_new_section(section_id, create_name);
                if !into_new {
                    return Err(not_found(format!(
                        "no section {section_id}; to move a note into the section this call creates, use sectionId \"new\""
                    )));
                }
            }
        }
        prepared.push((note.id, base.to_owned(), step.clone(), into_new));
    }

    let mut created = None;
    if let Some(course_id) = create_course {
        let plan = organize_command(
            store,
            json!({"kind": "createSection", "section": {
                "id": new_id(), "courseId": course_id, "name": create_name, "order": 0,
            }}),
        )?;
        created = plan.sections.into_iter().next();
    }
    let mut moved = Vec::with_capacity(prepared.len());
    for (note_id, base, step, into_new) in prepared {
        let section_id = match (&created, into_new) {
            (Some(section), true) => json!(section.id),
            _ => step["sectionId"].clone(),
        };
        moved.push(edit(
            store,
            run_id,
            &note_id,
            &base,
            json!({"courseId": step["courseId"], "sectionId": section_id}),
        )?);
    }
    Ok(json!({"createdSection": created, "movedNotes": moved}))
}
