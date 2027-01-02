//! The rows around an agent's writes, and the undo of its whole run. The
//! rules are `notabene_core::note::undo::run`.
use std::collections::HashMap;

use notabene_core::command::ManualLinks;
use notabene_core::note::undo::run::{
    self, Decision, NoteSeen, RunJournal, RunSeen, RunUndo, State, Use, Version, Watch,
};
use rusqlite::{Connection, OptionalExtension};

use super::organization::{self, ids_for};
use super::{notes, tasks, DbError, DbResult, LibraryChange, Store};

/// What `watch` names, as one picture of the library.
pub fn observe(store: &Store, run_id: &str, watch: &Watch) -> DbResult<RunSeen> {
    store.with(|connection| {
        let tx = connection.unchecked_transaction()?;
        let mut seen = RunSeen::default();
        for id in &watch.notes {
            if let Some(note) = notes::get_in(&tx, id)? {
                let first = tx
                    .query_row(
                        "SELECT id FROM snapshots WHERE note_id = ?1 AND run_id = ?2
                         ORDER BY created_at, rowid LIMIT 1",
                        [id.as_str(), run_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                seen.notes.push(NoteSeen::new(&note, first));
            }
        }
        if let Some(id) = &watch.task {
            let children = ids_for(
                &tx,
                "SELECT id FROM tasks WHERE parent_id = ? ORDER BY id",
                id,
            )?;
            for id in std::iter::once(id).chain(&children) {
                seen.tasks.extend(tasks::get_in(&tx, id)?);
            }
            if watch.links {
                seen.links.push(manual_links(&tx, id)?);
            }
        }
        if watch.tags {
            seen.tags = organization::list_tags_in(&tx)?;
        }
        if watch.courses {
            seen.courses = organization::list_courses_in(&tx)?;
        }
        if let Some(course) = &watch.sections {
            seen.sections = organization::list_sections_in(&tx, course)?;
        }
        tx.commit()?;
        Ok(seen)
    })
}

fn manual_links(connection: &Connection, task_id: &str) -> DbResult<ManualLinks> {
    Ok(ManualLinks {
        task_id: task_id.to_owned(),
        note_ids: ids_for(
            connection,
            "SELECT note_id FROM task_notes WHERE task_id = ? AND origin = 'manual'
             ORDER BY note_id",
            task_id,
        )?,
    })
}

fn read_state(tx: &Connection, run_id: &str, run: &RunJournal) -> DbResult<State> {
    let reads = run.reads();
    let mut state = State {
        courses: organization::list_courses_in(tx)?,
        sections: organization::list_all_sections_in(tx)?,
        tags: organization::list_tags_in(tx)?,
        ..Default::default()
    };
    for id in &reads.notes {
        state.notes.extend(notes::get_in(tx, id)?);
    }
    for id in &reads.versions {
        let version = tx
            .query_row(
                "SELECT s.note_id, s.run_id, s.title, s.doc_json,
                        (SELECT max(created_at) FROM snapshots
                          WHERE note_id = s.note_id AND run_id = ?2)
                   FROM snapshots s WHERE s.id = ?1",
                [id.as_str(), run_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get::<_, String>(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()?;
        if let Some((note_id, run_id, title, doc, last)) = version {
            state.versions.push(Version {
                id: id.clone(),
                note_id,
                run_id,
                title,
                doc: serde_json::from_str(&doc)?,
                last,
            });
        }
    }
    for id in &reads.tasks {
        if let Some(task) = tasks::get_in(tx, id)? {
            state.links.push(manual_links(tx, id)?);
            state.tasks.push(task);
        }
    }
    for id in reads.linked_notes {
        let exists = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM notes WHERE id = ?)",
            [&id],
            |row| row.get::<_, bool>(0),
        )?;
        if exists {
            state.linked_notes.push(id);
        }
    }
    let mut uses = |container: &str, sql: [&str; 2]| -> DbResult<()> {
        for sql in sql {
            state
                .uses
                .extend(ids_for(tx, sql, container)?.into_iter().map(|by| Use {
                    container: container.to_owned(),
                    by,
                }));
        }
        Ok(())
    };
    let journal = &run.undo_journal;
    for id in &journal.created_tag_ids {
        uses(
            id,
            [
                "SELECT note_id FROM note_tags WHERE tag_id = ?",
                "SELECT task_id FROM task_tags WHERE tag_id = ?",
            ],
        )?;
    }
    for course in &journal.created_courses {
        uses(
            &course.id,
            [
                "SELECT id FROM notes WHERE course_id = ?",
                "SELECT id FROM tasks WHERE course_id = ?",
            ],
        )?;
    }
    for section in &journal.created_sections {
        for by in ids_for(tx, "SELECT id FROM notes WHERE section_id = ?", &section.id)? {
            state.uses.push(Use {
                container: section.id.clone(),
                by,
            });
        }
    }
    Ok(state)
}

/// All of it or none: nothing leaves the transaction if a later row fails.
pub fn undo(
    store: &Store,
    run_id: &str,
    run: &RunJournal,
    held: &HashMap<String, String>,
    now: &str,
    mut snapshot_id: impl FnMut() -> String,
) -> DbResult<RunUndo> {
    store.tracked(LibraryChange::Library, |tx, history| {
        let state = read_state(tx, run_id, run)?;
        let bases: HashMap<String, String> = state
            .notes
            .iter()
            .map(|note| (note.id.clone(), note.updated_at.clone()))
            .collect();
        let plan =
            match run::undo(history, run_id, run, held, state, now).map_err(DbError::Other)? {
                Decision::Undo(plan) => plan,
                Decision::Refused { why, notes } => return Ok(RunUndo::Refused { why, notes }),
            };
        for (note, version) in plan
            .notes
            .iter()
            .map(|note| (note, true))
            .chain(plan.archived.iter().map(|note| (note, false)))
        {
            if version {
                notes::snapshot_in(
                    tx,
                    &snapshot_id(),
                    &note.id,
                    "restore",
                    None,
                    &note.updated_at,
                )?;
            }
            if !notes::replace_in(tx, note, &bases[&note.id])? {
                return Err(DbError::Other("note changed during undo".into()));
            }
        }
        if !plan.notes.is_empty() {
            notes::resolve_id_links_in(tx, &plan.notes)?;
        }
        for (ids, at) in [(&plan.trash, Some(now)), (&plan.untrash, None)] {
            for id in ids {
                tx.execute(
                    "UPDATE notes SET trashed_at = ?1 WHERE id = ?2",
                    rusqlite::params![at, id],
                )?;
            }
        }
        for task in &plan.tasks {
            tasks::upsert_in(tx, task)?;
        }
        for links in &plan.links {
            tasks::set_manual_note_links_in(tx, &links.task_id, &links.note_ids)?;
        }
        tasks::trash_in(tx, &plan.trash_tasks, now)?;
        for id in &plan.delete_tags {
            organization::delete_tag_in(tx, id)?;
        }
        for tag in &plan.tags {
            organization::upsert_tag_in(tx, tag)?;
        }
        for id in &plan.delete_sections {
            organization::delete_section_in(tx, id)?;
        }
        for id in &plan.delete_courses {
            organization::delete_course_in(tx, id)?;
        }
        Ok(plan.receipt(held))
    })
}

#[cfg(test)]
mod tests;
