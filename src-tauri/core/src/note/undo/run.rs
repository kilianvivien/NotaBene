//! What an agent's run changed, and how to take it back (plan 2.1, phase 1).
//! The in-app agent and the student's own agent share these rules. The host
//! reads the rows around each write and commits the undo in one transaction.
//! The journal's JSON is `AgentUndoJournalSchema`, older runs included.
use super::{UndoHistory, UndoOutcome, UndoRequest};
use crate::command::ManualLinks;
use crate::library::{Course, Note, Section, Tag, Task};
use crate::note::{History, NoteEdit, NotePatch};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// A note's place as it stood before the run.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct NoteBefore {
    pub note_id: String,
    pub course_id: Option<String>,
    pub section_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub pinned: bool,
    pub archived: bool,
    /// Absent from runs recorded before the Trash tools.
    #[serde(
        default,
        deserialize_with = "crate::present",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(feature = "bindings", ts(type = "string | null", optional))]
    pub trashed_at: Option<Option<String>>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct UndoJournal {
    pub notes_before: Vec<NoteBefore>,
    pub created_note_ids: Vec<String>,
    pub created_courses: Vec<Course>,
    pub created_sections: Vec<Section>,
    pub created_tag_ids: Vec<String>,
    pub tags_before_rename: Vec<Tag>,
    /// The `*After` rows are how an undo knows that something moved on since.
    /// Runs recorded without them are put back without that check.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "bindings", ts(as = "Option<Vec<Tag>>", optional))]
    pub tags_after_rename: Vec<Tag>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "bindings", ts(as = "Option<Vec<Task>>", optional))]
    pub tasks_before: Vec<Task>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "bindings", ts(as = "Option<Vec<Task>>", optional))]
    pub tasks_after: Vec<Task>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "bindings", ts(as = "Option<Vec<String>>", optional))]
    pub created_task_ids: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "bindings", ts(as = "Option<Vec<ManualLinks>>", optional))]
    pub task_links_before: Vec<ManualLinks>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "bindings", ts(as = "Option<Vec<ManualLinks>>", optional))]
    pub task_links_after: Vec<ManualLinks>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct TouchedNote {
    pub note_id: String,
    pub title: String,
    pub snapshot_id: Option<String>,
    pub created: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct RunJournal {
    pub touched_notes: Vec<TouchedNote>,
    pub undo_journal: UndoJournal,
}

/// The rows one call can change, to be read before and after it.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Watch {
    pub notes: Vec<String>,
    /// With its subtasks: completing or trashing a task takes them along.
    pub task: Option<String>,
    pub links: bool,
    pub tags: bool,
    pub courses: bool,
    /// The course whose sections may gain one.
    pub sections: Option<String>,
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

impl Watch {
    pub fn new(tool: &str, args: &Value) -> Self {
        let one = || text(&args["noteId"]).into_iter().collect::<Vec<_>>();
        let each = |list: &str, key: &str| -> Vec<String> {
            args[list]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|row| text(&row[key]))
                .collect()
        };
        let mut watch = Self::default();
        watch.notes = match tool {
            "update_note" | "visualize_note" => one(),
            "manage_tags" => one().into_iter().chain(each("notes", "noteId")).collect(),
            "trash_notes" | "restore_notes" | "archive_notes" => each("notes", "noteId"),
            "merge_notes" if !matches!(args["sourceFate"].as_str(), None | Some("keep")) => {
                each("notes", "noteId")
            }
            "organize" => each("moves", "noteId"),
            "link_mentions" => each("links", "sourceId"),
            "generate_flashcards" => text(&args["target"]["noteId"]).into_iter().collect(),
            _ => Vec::new(),
        };
        let mut seen = HashSet::new();
        watch.notes.retain(|id| seen.insert(id.clone()));
        if matches!(tool, "update_task" | "complete_task" | "link_task_note") {
            watch.task = text(&args["taskId"]);
            watch.links = tool == "link_task_note";
        }
        watch.tags = matches!(tool, "manage_tags" | "create_note" | "synthesize_notes");
        watch.courses = tool == "create_course";
        if tool == "organize" {
            watch.sections = text(&args["createSection"]["courseId"]);
        }
        watch
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct NoteSeen {
    #[serde(flatten)]
    pub place: NoteBefore,
    pub title: String,
    pub updated_at: String,
    /// The first version this run saved of it: the note before the run.
    pub snapshot_id: Option<String>,
}

impl NoteSeen {
    pub fn new(note: &Note, snapshot_id: Option<String>) -> Self {
        Self {
            place: NoteBefore {
                note_id: note.id.clone(),
                course_id: note.course_id.clone(),
                section_id: note.section_id.clone(),
                tag_ids: note.tag_ids.clone(),
                pinned: note.pinned,
                archived: note.archived,
                trashed_at: Some(note.trashed_at.clone()),
            },
            title: note.title.clone(),
            updated_at: note.updated_at.clone(),
            snapshot_id,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct RunSeen {
    pub notes: Vec<NoteSeen>,
    pub tasks: Vec<Task>,
    pub links: Vec<ManualLinks>,
    pub tags: Vec<Tag>,
    pub courses: Vec<Course>,
    pub sections: Vec<Section>,
}

/// What a call answered that it made.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct RunMade {
    pub id: String,
    pub title: String,
    pub updated_at: String,
}

fn add(ids: &mut Vec<String>, id: &str) {
    if !ids.iter().any(|known| known == id) {
        ids.push(id.to_owned());
    }
}

fn put<T>(rows: &mut Vec<T>, row: T, same: impl Fn(&T, &T) -> bool) {
    match rows.iter_mut().find(|known| same(known, &row)) {
        Some(known) => *known = row,
        None => rows.push(row),
    }
}

/// The same task, whether or not its reminder went off in between.
fn same_task(a: &Task, b: &Task) -> bool {
    let value = |task: &Task| {
        let mut task = task.clone();
        task.reminded_at = None;
        serde_json::to_value(task).ok()
    };
    value(a) == value(b)
}

fn same_links(a: &ManualLinks, b: &ManualLinks) -> bool {
    a.note_ids.iter().collect::<HashSet<_>>() == b.note_ids.iter().collect::<HashSet<_>>()
}

impl RunJournal {
    /// Add one call, also when it failed: it may have written before it did.
    pub fn record(&mut self, tool: &str, before: RunSeen, after: RunSeen, made: Option<RunMade>) {
        let journal = &mut self.undo_journal;
        if let Some(made) = made {
            match tool {
                "create_task" => add(&mut journal.created_task_ids, &made.id),
                "create_note" | "merge_notes" | "synthesize_notes" => {
                    add(&mut journal.created_note_ids, &made.id);
                    touch(
                        &mut self.touched_notes,
                        TouchedNote {
                            note_id: made.id,
                            title: made.title,
                            snapshot_id: None,
                            created: true,
                            updated_at: Some(made.updated_at),
                        },
                    );
                }
                _ => {}
            }
        }
        for note in before.notes {
            let id = &note.place.note_id;
            if !journal.created_note_ids.contains(id)
                && !journal
                    .notes_before
                    .iter()
                    .any(|known| &known.note_id == id)
            {
                journal.notes_before.push(note.place);
            }
        }
        for note in after.notes {
            touch(
                &mut self.touched_notes,
                TouchedNote {
                    note_id: note.place.note_id,
                    title: note.title,
                    snapshot_id: note.snapshot_id,
                    created: false,
                    updated_at: Some(note.updated_at),
                },
            );
        }

        for task in after.tasks {
            if journal.created_task_ids.contains(&task.id) {
                continue;
            }
            let known = journal.tasks_before.iter().any(|row| row.id == task.id);
            let Some(prior) = before.tasks.iter().find(|row| row.id == task.id) else {
                continue;
            };
            if same_task(prior, &task) {
                continue;
            }
            if !known {
                journal.tasks_before.push(prior.clone());
            }
            put(&mut journal.tasks_after, task, |a, b| a.id == b.id);
        }
        for links in after.links {
            if journal.created_task_ids.contains(&links.task_id) {
                continue;
            }
            let of = |row: &&ManualLinks| row.task_id == links.task_id;
            let Some(prior) = before.links.iter().find(of) else {
                continue;
            };
            if same_links(prior, &links) {
                continue;
            }
            if !journal.task_links_before.iter().any(|row| of(&row)) {
                journal.task_links_before.push(prior.clone());
            }
            put(&mut journal.task_links_after, links, |a, b| {
                a.task_id == b.task_id
            });
        }

        for course in after.courses {
            if !before.courses.iter().any(|row| row.id == course.id)
                && !journal
                    .created_courses
                    .iter()
                    .any(|row| row.id == course.id)
            {
                journal.created_courses.push(course);
            }
        }
        for section in after.sections {
            if !before.sections.iter().any(|row| row.id == section.id)
                && !journal
                    .created_sections
                    .iter()
                    .any(|row| row.id == section.id)
            {
                journal.created_sections.push(section);
            }
        }
        for tag in after.tags {
            let Some(prior) = before.tags.iter().find(|row| row.id == tag.id) else {
                add(&mut journal.created_tag_ids, &tag.id);
                continue;
            };
            if journal.created_tag_ids.contains(&tag.id)
                || (prior.name == tag.name && prior.namespace == tag.namespace)
            {
                continue;
            }
            if !journal
                .tags_before_rename
                .iter()
                .any(|row| row.id == tag.id)
            {
                journal.tags_before_rename.push(prior.clone());
            }
            put(&mut journal.tags_after_rename, tag, |a, b| a.id == b.id);
        }
    }

    /// What the undo has to read.
    pub fn reads(&self) -> Reads {
        let journal = &self.undo_journal;
        let tasks = journal.tasks_before.iter().map(|task| &task.id);
        let linked = journal.task_links_before.iter().map(|row| &row.task_id);
        let mut ids: Vec<String> = Vec::new();
        for id in tasks.chain(linked).chain(&journal.created_task_ids) {
            add(&mut ids, id);
        }
        Reads {
            notes: self
                .touched_notes
                .iter()
                .map(|n| n.note_id.clone())
                .collect(),
            versions: self
                .touched_notes
                .iter()
                .filter(|note| !note.created)
                .filter_map(|note| note.snapshot_id.clone())
                .collect(),
            tasks: ids,
            linked_notes: journal
                .task_links_before
                .iter()
                .flat_map(|row| row.note_ids.iter().cloned())
                .collect(),
        }
    }
}

fn touch(notes: &mut Vec<TouchedNote>, note: TouchedNote) {
    match notes.iter_mut().find(|known| known.note_id == note.note_id) {
        Some(known) => {
            known.title = note.title;
            known.updated_at = note.updated_at;
            known.created |= note.created;
            if known.snapshot_id.is_none() {
                known.snapshot_id = note.snapshot_id;
            }
        }
        None => notes.push(note),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reads {
    pub notes: Vec<String>,
    pub versions: Vec<String>,
    pub tasks: Vec<String>,
    pub linked_notes: Vec<String>,
}

/// A saved version, for a run that outlived the session's history.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: String,
    pub note_id: String,
    pub run_id: Option<String>,
    pub title: String,
    pub doc: Value,
    /// When the same run last saved a version of the note.
    pub last: Option<String>,
}

/// A note or task that is in a course or section, or carries a tag.
#[derive(Debug, Deserialize)]
pub struct Use {
    pub container: String,
    pub by: String,
}

/// Everything the undo decides on, read in the transaction that commits it.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub notes: Vec<Note>,
    pub versions: Vec<Version>,
    pub tasks: Vec<Task>,
    pub links: Vec<ManualLinks>,
    /// Those of `Reads::linked_notes` that still exist.
    pub linked_notes: Vec<String>,
    pub courses: Vec<Course>,
    pub sections: Vec<Section>,
    pub tags: Vec<Tag>,
    /// Of the courses, sections and tags the run made.
    pub uses: Vec<Use>,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum KeptKind {
    Note,
    Task,
    Tag,
    Section,
    Course,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum KeptWhy {
    /// Edited since the run.
    Changed,
    /// Deleted since the run.
    Gone,
    /// Something outside the run uses it now.
    InUse,
    /// Another tag has the old name.
    NameTaken,
}

/// Something the undo left as it is.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct Kept {
    pub kind: KeptKind,
    pub id: String,
    pub name: String,
    pub why: KeptWhy,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum Refusal {
    /// A note changed after the run. Nothing was undone.
    Changed,
    /// The version to go back to is no longer there.
    NoVersion,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// Back to how they were. Their current text is saved as a version first.
    pub notes: Vec<Note>,
    /// RunMade by the run: archived, never deleted.
    pub archived: Vec<Note>,
    pub trash: Vec<String>,
    pub untrash: Vec<String>,
    pub tasks: Vec<Task>,
    pub links: Vec<ManualLinks>,
    pub trash_tasks: Vec<String>,
    pub tags: Vec<Tag>,
    pub delete_tags: Vec<String>,
    pub delete_sections: Vec<String>,
    pub delete_courses: Vec<String>,
    pub restored: Restored,
    pub kept: Vec<Kept>,
}

/// What an undo did, in numbers, to be said to the student.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct Restored {
    /// As they were before the run.
    pub notes: usize,
    pub tasks: usize,
    /// Old names of tags.
    pub tags: usize,
    /// Made by the run: notes now archived, tasks now in the Trash.
    pub archived_notes: usize,
    pub trashed_tasks: usize,
    /// Made by the run, and deleted.
    pub deleted_tags: usize,
    pub deleted_sections: usize,
    pub deleted_courses: usize,
}

#[derive(Debug, Serialize)]
pub enum Decision {
    Undo(Box<Plan>),
    Refused {
        why: Refusal,
        /// Their titles.
        notes: Vec<String>,
    },
}

/// What the webview is told.
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum RunUndo {
    Undone {
        /// Only those the caller holds a revision of.
        notes: Vec<Note>,
        moved: Vec<String>,
        trashed: Vec<String>,
        restored: Restored,
        kept: Vec<Kept>,
    },
    Refused {
        why: Refusal,
        notes: Vec<String>,
    },
}

impl Plan {
    fn count(&self) -> Restored {
        let notes: HashSet<&String> = self
            .notes
            .iter()
            .map(|note| &note.id)
            .chain(&self.trash)
            .chain(&self.untrash)
            .collect();
        let links = self.links.iter().map(|links| &links.task_id);
        let tasks: HashSet<&String> = self
            .tasks
            .iter()
            .map(|task| &task.id)
            .chain(links)
            .collect();
        Restored {
            notes: notes.len(),
            tasks: tasks.len(),
            tags: self.tags.len(),
            archived_notes: self.archived.len(),
            trashed_tasks: self.trash_tasks.len(),
            deleted_tags: self.delete_tags.len(),
            deleted_sections: self.delete_sections.len(),
            deleted_courses: self.delete_courses.len(),
        }
    }

    pub fn receipt(self, held: &HashMap<String, String>) -> RunUndo {
        let moved = self.notes.iter().map(|note| note.id.clone()).collect();
        let notes = self.notes.into_iter().chain(self.archived);
        RunUndo::Undone {
            notes: notes.filter(|note| held.contains_key(&note.id)).collect(),
            moved,
            trashed: self.trash,
            restored: self.restored,
            kept: self.kept,
        }
    }
}

/// Decide the whole undo. One note that changed since refuses it all: half a
/// run taken back is harder to understand than none. Anything else that moved
/// on is left alone and named. `held` is the revision the caller is showing.
pub fn undo(
    history: &mut UndoHistory,
    run_id: &str,
    run: &RunJournal,
    held: &HashMap<String, String>,
    mut state: State,
    now: &str,
) -> Result<Decision, String> {
    let journal = &run.undo_journal;
    let mut plan = Plan::default();
    let mut next = history.clone();
    let mut changed = Vec::new();
    let mut no_version = Vec::new();
    let courses: HashSet<String> = state.courses.iter().map(|c| c.id.clone()).collect();
    let sections: HashMap<String, String> = state
        .sections
        .iter()
        .map(|s| (s.id.clone(), s.course_id.clone()))
        .collect();
    let tags: HashSet<String> = state.tags.iter().map(|t| t.id.clone()).collect();

    for touched in &run.touched_notes {
        let id = &touched.note_id;
        let Some(at) = state.notes.iter().position(|note| &note.id == id) else {
            plan.kept.push(Kept {
                kind: KeptKind::Note,
                id: id.clone(),
                name: touched.title.clone(),
                why: KeptWhy::Gone,
            });
            continue;
        };
        let current = state.notes.swap_remove(at);
        if held.get(id).is_some_and(|base| base != &current.updated_at) {
            changed.push(current.title);
            continue;
        }
        if touched.created {
            if !current.archived {
                let edit = NoteEdit {
                    note_id: id.clone(),
                    base_updated_at: current.updated_at.clone(),
                    patch: NotePatch {
                        archived: Some(true),
                        ..Default::default()
                    },
                    history: History::User { cause: None },
                    run_id: None,
                };
                if let Some(edit) = edit.plan(current.clone(), now)? {
                    next.record(&current, &edit.note, None);
                    plan.archived.push(edit.note);
                }
            }
            continue;
        }
        let was_trashed = journal
            .notes_before
            .iter()
            .find(|row| &row.note_id == id)
            .and_then(|row| row.trashed_at.as_ref())
            .map(Option::is_some);
        let trashed = current.trashed_at.is_some();
        if let Some(snapshot) = &touched.snapshot_id {
            let title = current.title.clone();
            let mut fallback = None;
            if !next.cursors.contains_key(id) {
                let version = state.versions.iter().position(|version| {
                    &version.id == snapshot
                        && &version.note_id == id
                        && version.run_id.as_deref() == Some(run_id)
                });
                let Some(version) = version.map(|at| state.versions.swap_remove(at)) else {
                    no_version.push(title);
                    continue;
                };
                let last = touched.updated_at.as_ref().or(version.last.as_ref());
                if last != Some(&current.updated_at) {
                    changed.push(title);
                    continue;
                }
                let place = journal.notes_before.iter().find(|row| &row.note_id == id);
                fallback = Some(NotePatch {
                    title: Some(version.title),
                    doc: Some(version.doc),
                    course_id: place.map(|row| row.course_id.clone()),
                    section_id: place.map(|row| row.section_id.clone()),
                    tag_ids: place.map(|row| row.tag_ids.clone()),
                    pinned: place.map(|row| row.pinned),
                    archived: place.map(|row| row.archived),
                });
            }
            let request = UndoRequest {
                note_id: id.clone(),
                base_updated_at: current.updated_at.clone(),
                redo: false,
                run_id: Some(run_id.to_owned()),
                fallback,
            };
            match next.travel(request, current, now)? {
                UndoOutcome::Applied { mut note, .. } => {
                    // A course, section or tag may have been deleted since.
                    note.course_id = note.course_id.filter(|id| courses.contains(id));
                    note.section_id = note
                        .section_id
                        .filter(|id| sections.get(id) == note.course_id.as_ref());
                    note.tag_ids.retain(|id| tags.contains(id));
                    plan.notes.push(note);
                }
                UndoOutcome::AlreadyUndone => {}
                _ => {
                    changed.push(title);
                    continue;
                }
            }
        }
        match was_trashed {
            Some(false) if trashed => plan.untrash.push(id.clone()),
            Some(true) if !trashed => plan.trash.push(id.clone()),
            _ => {}
        }
    }
    if !changed.is_empty() {
        return Ok(Decision::Refused {
            why: Refusal::Changed,
            notes: changed,
        });
    }
    if !no_version.is_empty() {
        return Ok(Decision::Refused {
            why: Refusal::NoVersion,
            notes: no_version,
        });
    }

    for prior in &journal.tasks_before {
        let current = state.tasks.iter().find(|task| task.id == prior.id);
        let after = journal.tasks_after.iter().find(|task| task.id == prior.id);
        let why = match (current, after) {
            (None, _) => KeptWhy::Gone,
            (Some(current), Some(after)) if !same_task(current, after) => KeptWhy::Changed,
            _ => {
                let mut task = prior.clone();
                task.course_id = task.course_id.filter(|id| courses.contains(id));
                task.tag_ids.retain(|id| tags.contains(id));
                plan.tasks.push(task);
                continue;
            }
        };
        plan.kept.push(Kept {
            kind: KeptKind::Task,
            id: prior.id.clone(),
            name: current.unwrap_or(prior).title.clone(),
            why,
        });
    }
    for prior in &journal.task_links_before {
        let of = |row: &&ManualLinks| row.task_id == prior.task_id;
        let Some(task) = state.tasks.iter().find(|task| task.id == prior.task_id) else {
            continue;
        };
        let current = state.links.iter().find(of);
        let after = journal.task_links_after.iter().find(of);
        if let (Some(current), Some(after)) = (current, after) {
            if !same_links(current, after) {
                if !plan.kept.iter().any(|kept| kept.id == task.id) {
                    plan.kept.push(Kept {
                        kind: KeptKind::Task,
                        id: task.id.clone(),
                        name: task.title.clone(),
                        why: KeptWhy::Changed,
                    });
                }
                continue;
            }
        }
        let mut links = prior.clone();
        links.note_ids.retain(|id| state.linked_notes.contains(id));
        plan.links.push(links);
    }
    plan.trash_tasks = state
        .tasks
        .iter()
        .filter(|task| task.trashed_at.is_none() && journal.created_task_ids.contains(&task.id))
        .map(|task| task.id.clone())
        .collect();

    // What this undo moves out of a course or off a tag no longer uses it.
    let leaving: HashSet<&str> = journal
        .created_note_ids
        .iter()
        .chain(&journal.created_task_ids)
        .map(String::as_str)
        .chain(plan.notes.iter().map(|note| note.id.as_str()))
        .chain(plan.tasks.iter().map(|task| task.id.as_str()))
        .collect();
    let staying: HashSet<(&str, &str)> = plan
        .notes
        .iter()
        .flat_map(|note| {
            let places = note.course_id.iter().chain(&note.section_id);
            places
                .chain(&note.tag_ids)
                .map(|id| (id.as_str(), note.id.as_str()))
        })
        .collect();
    let used = |id: &str| {
        staying.iter().any(|(container, _)| *container == id)
            || state
                .uses
                .iter()
                .any(|row| row.container == id && !leaving.contains(row.by.as_str()))
    };
    let mut kept = Vec::new();
    for id in journal.created_tag_ids.iter().rev() {
        let Some(tag) = state.tags.iter().find(|tag| &tag.id == id) else {
            continue;
        };
        if used(id) {
            kept.push((KeptKind::Tag, id, &tag.name));
        } else {
            plan.delete_tags.push(id.clone());
        }
    }
    for made in journal.created_sections.iter().rev() {
        let Some(section) = state.sections.iter().find(|row| row.id == made.id) else {
            continue;
        };
        if used(&made.id) {
            kept.push((KeptKind::Section, &made.id, &section.name));
        } else {
            plan.delete_sections.push(made.id.clone());
        }
    }
    for made in journal.created_courses.iter().rev() {
        let Some(course) = state.courses.iter().find(|row| row.id == made.id) else {
            continue;
        };
        let sections = state
            .sections
            .iter()
            .any(|row| row.course_id == made.id && !plan.delete_sections.contains(&row.id));
        if sections || used(&made.id) {
            kept.push((KeptKind::Course, &made.id, &course.name));
        } else {
            plan.delete_courses.push(made.id.clone());
        }
    }
    let kept = kept.into_iter().map(|(kind, id, name)| Kept {
        kind,
        id: id.clone(),
        name: name.clone(),
        why: KeptWhy::InUse,
    });
    plan.kept.extend(kept.collect::<Vec<_>>());

    // Last renamed first, and after the tags that go: either may be what
    // stands on the old name.
    let same_name = |a: &Tag, b: &Tag| {
        a.namespace.as_deref().unwrap_or("") == b.namespace.as_deref().unwrap_or("")
            && a.name.eq_ignore_ascii_case(&b.name)
    };
    state.tags.retain(|tag| !plan.delete_tags.contains(&tag.id));
    for prior in journal.tags_before_rename.iter().rev() {
        let after = journal
            .tags_after_rename
            .iter()
            .find(|tag| tag.id == prior.id);
        let at = state.tags.iter().position(|tag| tag.id == prior.id);
        let current = at.map(|at| &state.tags[at]);
        let taken = state
            .tags
            .iter()
            .any(|tag| tag.id != prior.id && same_name(tag, prior));
        let why = match (current, after) {
            (None, _) => KeptWhy::Gone,
            (Some(current), Some(after))
                if current.name != after.name || current.namespace != after.namespace =>
            {
                KeptWhy::Changed
            }
            _ if taken => KeptWhy::NameTaken,
            (Some(current), _) => {
                let tag = Tag {
                    color: current.color.clone(),
                    ..prior.clone()
                };
                plan.tags.push(tag.clone());
                state.tags[at.expect("a current tag")] = tag;
                continue;
            }
        };
        plan.kept.push(Kept {
            kind: KeptKind::Tag,
            id: prior.id.clone(),
            name: current.unwrap_or(prior).name.clone(),
            why,
        });
    }

    plan.restored = plan.count();
    next.trim();
    *history = next;
    Ok(Decision::Undo(Box::new(plan)))
}
