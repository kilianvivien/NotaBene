use std::sync::{atomic::AtomicBool, Arc, Mutex};

use notabene_core::library::{Course, Section, Tag};
use notabene_core::note::undo::run::{Kept, KeptKind, KeptWhy, Refusal, RunMade};
use notabene_core::task::TaskCommand;
use serde_json::{json, Value};

use super::*;
use crate::db::migrations;
use crate::db::model::{Note, Task};

const RUN: &str = "agent_1";

fn store() -> Store {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch("PRAGMA foreign_keys = ON;")
        .unwrap();
    let store = Store {
        semantic_changes: Default::default(),
        notify: None,
        history: Default::default(),
        connection: Arc::new(Mutex::new(connection)),
        read_only: Arc::new(AtomicBool::new(false)),
    };
    migrations::run(&store).unwrap();
    store
}

/// A later instant each time, as the clock gives.
fn now() -> String {
    static TICK: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let tick = TICK.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("2026-12-20T10:{:02}:{:02}.000Z", tick / 60, tick % 60)
}

fn ids() -> impl FnMut() -> String {
    || format!("s-{}", now())
}

fn doc(text: &str) -> Value {
    json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]})
}

fn note(store: &Store, id: &str, title: &str) -> Note {
    let new = serde_json::from_value(json!({"id":id,"title":title,"doc":doc("Before")})).unwrap();
    notes::create(store, vec![new], &now()).unwrap().remove(0)
}

fn task(store: &Store, id: &str, title: &str, parent: Option<&str>) -> Task {
    let task: Task = serde_json::from_value(json!({
        "id":id,"title":title,"details":"","status":"todo","priority":"none","courseId":null,
        "parentId":parent,"tagIds":[],"dueAt":null,"remindAt":null,"remindedAt":null,
        "recurrence":null,"completedAt":null,"lastCompletedAt":null,"trashedAt":null,
        "createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","order":0
    }))
    .unwrap();
    tasks::upsert(store, &task).unwrap();
    task
}

fn tag(id: &str, name: &str) -> Tag {
    Tag {
        id: id.into(),
        namespace: None,
        name: name.into(),
        color: "blue".into(),
    }
}

fn edit(store: &Store, id: &str, patch: Value, source: &str, run: Option<&str>) -> Note {
    let base = notes::get(store, id).unwrap().unwrap().updated_at;
    let edit = serde_json::from_value(json!({"noteId":id,"baseUpdatedAt":base,"patch":patch,
        "history":{"source":source},"runId":run}))
    .unwrap();
    let at = now();
    notes::edit(store, edit, &format!("v-{at}"), &at)
        .unwrap()
        .unwrap()
}

/// One call of the run, journalled as both agents journal it.
fn call(store: &Store, run: &mut RunJournal, tool: &str, args: Value, write: impl FnOnce()) {
    made(store, run, tool, args, || {
        write();
        None
    });
}

fn made(
    store: &Store,
    run: &mut RunJournal,
    tool: &str,
    args: Value,
    write: impl FnOnce() -> Option<RunMade>,
) {
    let watch = Watch::new(tool, &args);
    let before = observe(store, RUN, &watch).unwrap();
    let made = write();
    run.record(tool, before, observe(store, RUN, &watch).unwrap(), made);
}

fn take_back(store: &Store, run: &RunJournal) -> RunUndo {
    undo(store, RUN, run, &HashMap::new(), &now(), ids()).unwrap()
}

fn kept(undone: RunUndo) -> Vec<Kept> {
    match undone {
        RunUndo::Undone { kept, .. } => kept,
        RunUndo::Refused { notes, .. } => panic!("refused over {notes:?}"),
    }
}

/// The relaunch: the session's history is gone, the saved versions are not.
fn relaunch(store: &Store) {
    *store.history.lock().unwrap() = Default::default();
}

#[test]
fn a_run_recorded_before_the_journal_moved_is_still_undone() {
    let store = store();
    note(&store, "n", "Lecture 3");
    task(&store, "t", "Read", None);
    task(&store, "made", "Revise", None);
    organization::upsert_tag(&store, &tag("exam", "exam")).unwrap();
    let after = edit(
        &store,
        "n",
        json!({"title":"Entropy","doc":doc("After"),"tagIds":["exam"]}),
        "agent",
        Some(RUN),
    );
    let version = notes::list_snapshots(&store, "n").unwrap().remove(0).id;
    let mut before = serde_json::to_value(tasks::get(&store, "t").unwrap()).unwrap();
    before["title"] = "Read chapter 2".into();
    // As 2.0 saved it: no rows from after the run, no revision of the note,
    // and fields of the record that the journal does not read.
    let run: RunJournal = serde_json::from_value(json!({
        "touchedNotes":[{"noteId":"n","title":"Entropy","snapshotId":version,"created":false}],
        "undoJournal":{
            "notesBefore":[{"noteId":"n","courseId":null,"sectionId":null,"tagIds":[],
                "pinned":false,"archived":false}],
            "createdNoteIds":[],"createdCourses":[],"createdSections":[],
            "createdTagIds":["exam"],"tagsBeforeRename":[],
            "tasksBefore":[before],"createdTaskIds":["made"]
        }
    }))
    .unwrap();
    relaunch(&store);
    let RunUndo::Undone { restored, kept, .. } = take_back(&store, &run) else {
        panic!("refused");
    };
    assert!(kept.is_empty());
    let expected = notabene_core::note::undo::run::Restored {
        notes: 1,
        tasks: 1,
        trashed_tasks: 1,
        deleted_tags: 1,
        ..Default::default()
    };
    assert_eq!(restored, expected);
    let note = notes::get(&store, "n").unwrap().unwrap();
    assert_eq!(
        (note.title.as_str(), note.plain_text.as_str()),
        ("Lecture 3", "Before")
    );
    assert!(note.tag_ids.is_empty() && note.updated_at > after.updated_at);
    assert!(organization::list_tags(&store).unwrap().is_empty());
    let title = |id: &str| tasks::get(&store, id).unwrap().unwrap().title;
    assert_eq!(title("t"), "Read chapter 2");
    let made = tasks::get(&store, "made").unwrap().unwrap();
    assert!(made.trashed_at.is_some());
}

#[test]
fn a_whole_turn_goes_back_and_says_what_it_left() {
    let store = store();
    for (id, title) in [("a", "First"), ("b", "Second")] {
        note(&store, id, title);
    }
    organization::upsert_tag(&store, &tag("old", "chem")).unwrap();
    organization::upsert_tag(&store, &tag("mine", "bio")).unwrap();
    for id in ["parent", "edited"] {
        task(&store, id, id, None);
    }
    task(&store, "child", "child", Some("parent"));
    let mut run = RunJournal::default();

    let course: Course = serde_json::from_value(json!({"id":"c","name":"Chemistry","color":"red",
        "icon":"book","order":0,"archived":false,"createdAt":"2026-12-01T10:00:00.000Z",
        "updatedAt":"2026-12-01T10:00:00.000Z"}))
    .unwrap();
    call(
        &store,
        &mut run,
        "create_course",
        json!({"name":"Chemistry"}),
        || organization::upsert_course(&store, &course).unwrap(),
    );
    call(
        &store,
        &mut run,
        "organize",
        json!({"createSection":{"courseId":"c","name":"Week 1"},"moves":[{"noteId":"a"},{"noteId":"b"}]}),
        || {
            let section = Section {
                id: "s".into(),
                course_id: "c".into(),
                name: "Week 1".into(),
                order: 0,
            };
            organization::upsert_section(&store, &section).unwrap();
            for id in ["a", "b"] {
                let place = json!({"courseId":"c","sectionId":"s"});
                edit(&store, id, place, "agent", Some(RUN));
            }
        },
    );
    call(
        &store,
        &mut run,
        "manage_tags",
        json!({"noteId":"a","rename":[]}),
        || {
            organization::upsert_tag(&store, &tag("old", "chemistry")).unwrap();
            organization::upsert_tag(&store, &tag("mine", "biology")).unwrap();
            organization::upsert_tag(&store, &tag("new", "week")).unwrap();
            edit(&store, "a", json!({"tagIds":["new"]}), "agent", Some(RUN));
        },
    );
    // Completing a task completes its subtasks.
    for id in ["parent", "edited"] {
        call(
            &store,
            &mut run,
            "complete_task",
            json!({"taskId":id}),
            || {
                let command: TaskCommand = serde_json::from_value(
                    json!({"kind":"complete","taskId":id,"done":true,"baseUpdatedAt":null}),
                )
                .unwrap();
                tasks::execute(&store, command, &now())
                    .unwrap()
                    .ok()
                    .unwrap();
            },
        );
    }
    call(
        &store,
        &mut run,
        "trash_notes",
        json!({"notes":[{"noteId":"b"}]}),
        || {
            let trash = serde_json::from_value(
                json!({"kind":"trash","ids":["b"],"trashed":true,"bases":null}),
            )
            .unwrap();
            notes::apply_selection(&store, &trash, &now()).unwrap();
        },
    );
    made(
        &store,
        &mut run,
        "create_note",
        json!({"title":"Summary"}),
        || {
            let note = note(&store, "made", "Summary");
            edit(&store, "made", json!({"courseId":"c"}), "agent", Some(RUN));
            Some(RunMade {
                id: note.id,
                title: note.title,
                updated_at: note.updated_at,
            })
        },
    );
    // The student goes on working.
    let mut edited = tasks::get(&store, "edited").unwrap().unwrap();
    edited.title = "Edited since".into();
    edited.updated_at = now();
    tasks::upsert(&store, &edited).unwrap();
    organization::upsert_tag(&store, &tag("mine", "life sciences")).unwrap();
    note(&store, "theirs", "Theirs");
    edit(
        &store,
        "theirs",
        json!({"courseId":"c","tagIds":["new"]}),
        "user",
        None,
    );

    let run: RunJournal =
        serde_json::from_value(serde_json::to_value(&run).unwrap()).expect("it survives saving");
    let mut left: Vec<_> = kept(take_back(&store, &run))
        .into_iter()
        .map(|kept| (kept.name, kept.why))
        .collect();
    left.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        left,
        [
            ("Chemistry".into(), KeptWhy::InUse),
            ("Edited since".into(), KeptWhy::Changed),
            ("life sciences".into(), KeptWhy::Changed),
            ("week".into(), KeptWhy::InUse),
        ]
    );
    for id in ["a", "b"] {
        let note = notes::get(&store, id).unwrap().unwrap();
        assert_eq!((note.course_id, note.section_id), (None, None));
        assert!(note.trashed_at.is_none() && note.tag_ids.is_empty());
    }
    let task = |id: &str| tasks::get(&store, id).unwrap().unwrap();
    assert_eq!(task("parent").status, "todo");
    assert_eq!(task("child").status, "todo");
    assert_eq!(task("edited").status, "done");
    assert!(notes::get(&store, "made").unwrap().unwrap().archived);
    let names: Vec<_> = organization::list_tags(&store).unwrap();
    assert!(names.iter().any(|tag| tag.name == "chem"));
    assert!(organization::list_sections(&store, "c").unwrap().is_empty());
    let theirs = notes::get(&store, "theirs").unwrap().unwrap();
    assert_eq!(
        (theirs.course_id.as_deref(), theirs.tag_ids.len()),
        (Some("c"), 1)
    );
}

#[test]
fn one_changed_note_or_one_failed_row_leaves_everything_as_it_was() {
    let store = store();
    let mut run = RunJournal::default();
    for (id, title) in [("a", "First"), ("b", "Second")] {
        note(&store, id, title);
        call(
            &store,
            &mut run,
            "update_note",
            json!({"noteId":id}),
            || {
                edit(&store, id, json!({"doc":doc("After")}), "agent", Some(RUN));
            },
        );
    }
    let text = |id: &str| notes::get(&store, id).unwrap().unwrap().plain_text;
    // The second version cannot be saved, after the first note went back.
    let same = || "same".to_owned();
    assert!(undo(&store, RUN, &run, &HashMap::new(), &now(), same).is_err());
    assert_eq!((text("a"), text("b")), ("After".into(), "After".into()));

    // The window shows a revision that is not the saved one.
    let held = HashMap::from([("a".to_owned(), "2026-01-01T00:00:00.000Z".to_owned())]);
    let refused = undo(&store, RUN, &run, &held, &now(), ids()).unwrap();
    assert!(
        matches!(refused, RunUndo::Refused { why: Refusal::Changed, notes } if notes == ["First"])
    );

    edit(
        &store,
        "b",
        json!({"doc":doc("Typed since")}),
        "editor",
        None,
    );
    for restarted in [false, true] {
        if restarted {
            relaunch(&store);
        }
        let refused = take_back(&store, &run);
        assert!(
            matches!(refused, RunUndo::Refused { why: Refusal::Changed, notes } if notes == ["Second"])
        );
        assert_eq!(
            (text("a"), text("b")),
            ("After".into(), "Typed since".into())
        );
    }

    // A note deleted for good is named and does not hold up the rest.
    notes::purge(&store, "b").unwrap();
    let left = kept(take_back(&store, &run));
    assert_eq!(
        left,
        [Kept {
            kind: KeptKind::Note,
            id: "b".into(),
            name: "Second".into(),
            why: KeptWhy::Gone
        }]
    );
    assert_eq!(text("a"), "Before");
}
