//! Courses, sections, and tags.

//! Every writer here comes in two halves: a `*_in` function that takes a bare
//! connection, and a thin wrapper that opens a transaction around it. The split
//! exists so `library_import` can call all of them inside *one* transaction —
//! the store's mutex is not reentrant, so a wrapper called from inside a
//! transaction would deadlock rather than nest.

use rusqlite::{Connection, OptionalExtension, Row};

use super::model::{Course, Section, Tag};
use super::{notes, tasks, DbResult, Store};

use super::LibraryChange;
use notabene_core::organization::{plan, OrganizationCommand, OrganizationPlan};

pub fn execute(
    store: &Store,
    command: OrganizationCommand,
    now: &str,
) -> DbResult<OrganizationPlan> {
    use OrganizationCommand::*;
    let domain = match &command {
        UpdateSection { section } | CreateSection { section } => {
            LibraryChange::Sections(section.course_id.clone())
        }
        ReorderSections { course_id, .. } => LibraryChange::Sections(course_id.clone()),
        UpdateTag { .. } | EnsureTags { .. } => LibraryChange::Tags,
        _ => LibraryChange::Courses,
    };
    store.write(domain, |tx| {
        let mut courses = Vec::new();
        let mut sections = Vec::new();
        let mut tags = Vec::new();
        match &command {
            Timetable { .. } | CreateCourse { .. } | ReorderCourses { .. } => {
                courses = list_courses_in(tx)?
            }
            UpdateSection { .. } | UpdateTag { .. } | UpdateCourse { .. } => {}
            CreateSection { section } => sections = list_sections_in(tx, &section.course_id)?,
            ReorderSections { course_id, .. } => sections = list_sections_in(tx, course_id)?,
            EnsureTags { .. } => tags = list_tags_in(tx)?,
        }
        let ordering = matches!(command, ReorderCourses { .. });
        let result = plan(command, courses, sections, tags, now).map_err(super::DbError::Other)?;
        for course in &result.courses {
            if ordering {
                // A sidebar drag cannot change a search token. Avoid rebuilding
                // the note and task indexes for every course in the library.
                tx.execute(
                    r#"UPDATE courses SET "order"=?1,updated_at=?2 WHERE id=?3"#,
                    rusqlite::params![course.order, course.updated_at, course.id],
                )?;
            } else {
                upsert_course_in(tx, course)?;
            }
        }
        for section in &result.sections {
            upsert_section_in(tx, section)?;
        }
        for tag in &result.tags {
            upsert_tag_in(tx, tag)?;
        }
        Ok(result)
    })
}

pub fn list_courses(store: &Store) -> DbResult<Vec<Course>> {
    store.with(|connection| list_courses_in(connection))
}

/// Read both ordered lists from one SQLite snapshot, even during an external write.
pub fn list_courses_and_sections(store: &Store) -> DbResult<(Vec<Course>, Vec<Section>)> {
    store.with(|connection| {
        let tx = connection.unchecked_transaction()?;
        let courses = list_courses_in(&tx)?;
        let sections = list_all_sections_in(&tx)?;
        tx.commit()?;
        Ok((courses, sections))
    })
}

const COURSE_SELECT: &str =
    "SELECT id, name, color, icon, professor, semester, credits, schedule, \
             \"order\", archived, created_at, updated_at, meetings_json, \
             lecture_recording, lecture_notify FROM courses";

fn row_to_course(row: &Row<'_>) -> rusqlite::Result<Course> {
    Ok(Course {
        id: row.get(0)?,
        name: row.get(1)?,
        color: row.get(2)?,
        icon: row.get(3)?,
        professor: row.get(4)?,
        semester: row.get(5)?,
        credits: row.get(6)?,
        schedule: row.get(7)?,
        order: row.get(8)?,
        archived: row.get::<_, i64>(9)? != 0,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        meetings: match row.get::<_, Option<String>>(12)? {
            Some(json) => serde_json::from_str(&json).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    12,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?,
            None => Vec::new(),
        },
        lecture_recording: row.get(13)?,
        lecture_notify: row.get::<_, i64>(14)? != 0,
    })
}

pub(super) fn course_in(connection: &Connection, id: &str) -> DbResult<Option<Course>> {
    Ok(connection
        .query_row(
            &format!("{COURSE_SELECT} WHERE id = ?"),
            [id],
            row_to_course,
        )
        .optional()?)
}

pub(crate) fn list_courses_in(connection: &Connection) -> DbResult<Vec<Course>> {
    let mut statement = connection.prepare(&format!("{COURSE_SELECT} ORDER BY \"order\""))?;
    let rows = statement
        .query_map([], row_to_course)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn upsert_course(store: &Store, course: &Course) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Courses, |transaction| {
        upsert_course_in(transaction, course)
    })
}

pub(crate) fn upsert_course_in(connection: &Connection, course: &Course) -> DbResult<()> {
    // NULL rather than `[]` for a course without a timetable, so a v9 row and
    // an untouched v10 row look the same.
    let meetings_json = if course.meetings.is_empty() {
        None
    } else {
        Some(serde_json::to_string(&course.meetings)?)
    };
    connection.execute(
        "INSERT INTO courses (id, name, color, icon, professor, semester, credits, \
         schedule, \"order\", archived, created_at, updated_at, meetings_json, \
         lecture_recording, lecture_notify) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15) \
         ON CONFLICT(id) DO UPDATE SET \
         name = excluded.name, color = excluded.color, icon = excluded.icon, \
         professor = excluded.professor, semester = excluded.semester, \
         credits = excluded.credits, schedule = excluded.schedule, \
         \"order\" = excluded.\"order\", archived = excluded.archived, \
         updated_at = excluded.updated_at, meetings_json = excluded.meetings_json, \
         lecture_recording = excluded.lecture_recording, \
         lecture_notify = excluded.lecture_notify",
        rusqlite::params![
            course.id,
            course.name,
            course.color,
            course.icon,
            course.professor,
            course.semester,
            course.credits,
            course.schedule,
            course.order,
            i64::from(course.archived),
            course.created_at,
            course.updated_at,
            meetings_json,
            course.lecture_recording,
            i64::from(course.lecture_notify),
        ],
    )?;
    let note_ids = ids_for(
        connection,
        "SELECT id FROM notes WHERE course_id = ?",
        &course.id,
    )?;
    for note_id in note_ids {
        notes::reindex_note(connection, &note_id)?;
    }
    // A task's search row carries its course name too, so a rename has to
    // reach both indexes or the old name keeps answering.
    let task_ids = ids_for(
        connection,
        "SELECT id FROM tasks WHERE course_id = ?",
        &course.id,
    )?;
    for task_id in task_ids {
        tasks::reindex_task(connection, &task_id)?;
    }
    Ok(())
}

/// Deleting a course does not delete its notes — the foreign key is
/// `ON DELETE SET NULL`, so they land back in the inbox. Its tasks are unfiled
/// the same way: an assignment outlives the course it was set for.
pub fn delete_course(store: &Store, course_id: &str) -> DbResult<()> {
    store.write(crate::db::LibraryChange::CourseDeleted, |connection| {
        delete_course_in(connection, course_id)
    })
}

pub(super) fn delete_course_in(connection: &Connection, course_id: &str) -> DbResult<()> {
    let note_ids = ids_for(
        connection,
        "SELECT id FROM notes WHERE course_id = ?",
        course_id,
    )?;
    let task_ids = ids_for(
        connection,
        "SELECT id FROM tasks WHERE course_id = ?",
        course_id,
    )?;
    connection.execute("DELETE FROM courses WHERE id = ?", [course_id])?;
    for note_id in note_ids {
        notes::reindex_note(connection, &note_id)?;
    }
    for task_id in task_ids {
        tasks::reindex_task(connection, &task_id)?;
    }
    Ok(())
}

pub fn list_sections(store: &Store, course_id: &str) -> DbResult<Vec<Section>> {
    store.with(|connection| list_sections_in(connection, course_id))
}

pub(super) fn list_sections_in(connection: &Connection, course_id: &str) -> DbResult<Vec<Section>> {
    let mut statement = connection.prepare(
        "SELECT id, course_id, name, \"order\" FROM sections \
             WHERE course_id = ? ORDER BY \"order\"",
    )?;
    let rows = statement
        .query_map([course_id], |row| {
            Ok(Section {
                id: row.get(0)?,
                course_id: row.get(1)?,
                name: row.get(2)?,
                order: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(crate) fn list_all_sections_in(connection: &Connection) -> DbResult<Vec<Section>> {
    let mut statement = connection.prepare(
        "SELECT id, course_id, name, \"order\" FROM sections
             ORDER BY course_id, \"order\"",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(Section {
                id: row.get(0)?,
                course_id: row.get(1)?,
                name: row.get(2)?,
                order: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn upsert_section(store: &Store, section: &Section) -> DbResult<()> {
    store.write(
        LibraryChange::Sections(section.course_id.clone()),
        |connection| upsert_section_in(connection, section),
    )
}

pub(crate) fn upsert_section_in(connection: &Connection, section: &Section) -> DbResult<()> {
    connection.execute(
        "INSERT INTO sections (id, course_id, name, \"order\") VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(id) DO UPDATE SET course_id = excluded.course_id, \
         name = excluded.name, \"order\" = excluded.\"order\"",
        rusqlite::params![section.id, section.course_id, section.name, section.order],
    )?;
    Ok(())
}

pub fn delete_section(store: &Store, section_id: &str) -> DbResult<()> {
    store.write(crate::db::LibraryChange::SectionDeleted, |connection| {
        delete_section_in(connection, section_id)
    })
}

pub(super) fn delete_section_in(connection: &Connection, section_id: &str) -> DbResult<()> {
    connection.execute("DELETE FROM sections WHERE id = ?", [section_id])?;
    Ok(())
}

pub fn list_tags(store: &Store) -> DbResult<Vec<Tag>> {
    store.with(|connection| list_tags_in(connection))
}

fn row_to_tag(row: &Row<'_>) -> rusqlite::Result<Tag> {
    Ok(Tag {
        id: row.get(0)?,
        namespace: row.get(1)?,
        name: row.get(2)?,
        color: row.get(3)?,
    })
}

pub(super) fn note_tags_in(connection: &Connection, note_id: &str) -> DbResult<Vec<Tag>> {
    let mut statement = connection.prepare(
        "SELECT t.id, t.namespace, t.name, t.color FROM tags t
         JOIN note_tags nt ON nt.tag_id = t.id WHERE nt.note_id = ? ORDER BY t.name, t.rowid",
    )?;
    let rows = statement
        .query_map([note_id], row_to_tag)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub(crate) fn list_tags_in(connection: &Connection) -> DbResult<Vec<Tag>> {
    let mut statement =
        connection.prepare("SELECT id, namespace, name, color FROM tags ORDER BY name, rowid")?;
    let rows = statement
        .query_map([], row_to_tag)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn upsert_tag(store: &Store, tag: &Tag) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Tags, |transaction| {
        upsert_tag_in(transaction, tag)
    })
}

pub(crate) fn upsert_tag_in(connection: &Connection, tag: &Tag) -> DbResult<()> {
    connection.execute(
        "INSERT INTO tags (id, namespace, name, color) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(id) DO UPDATE SET namespace = excluded.namespace, \
         name = excluded.name, color = excluded.color",
        rusqlite::params![tag.id, tag.namespace, tag.name, tag.color],
    )?;
    let note_ids = ids_for(
        connection,
        "SELECT note_id FROM note_tags WHERE tag_id = ?",
        &tag.id,
    )?;
    for note_id in note_ids {
        notes::reindex_note(connection, &note_id)?;
    }
    Ok(())
}

pub fn delete_tag(store: &Store, tag_id: &str) -> DbResult<()> {
    store.write(crate::db::LibraryChange::TagLinks, |connection| {
        delete_tag_in(connection, tag_id)
    })
}

pub(super) fn delete_tag_in(connection: &Connection, tag_id: &str) -> DbResult<()> {
    let note_ids = ids_for(
        connection,
        "SELECT note_id FROM note_tags WHERE tag_id = ?",
        tag_id,
    )?;
    connection.execute("DELETE FROM tags WHERE id = ?", [tag_id])?;
    for note_id in note_ids {
        notes::reindex_note(connection, &note_id)?;
    }
    Ok(())
}

pub fn merge_tags(store: &Store, from_tag_id: &str, into_tag_id: &str) -> DbResult<()> {
    if from_tag_id == into_tag_id {
        return Err(super::DbError::Other(
            "cannot merge a tag into itself".into(),
        ));
    }
    store.write(crate::db::LibraryChange::TagLinks, |transaction| {
        let affected = ids_for(
            transaction,
            "SELECT note_id FROM note_tags WHERE tag_id = ?",
            from_tag_id,
        )?;
        // `OR IGNORE`: a note already carrying both tags must not fail the
        // merge on the primary-key conflict.
        transaction.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag_id) \
             SELECT note_id, ?1 FROM note_tags WHERE tag_id = ?2",
            rusqlite::params![into_tag_id, from_tag_id],
        )?;
        // Both entity types reference the same tag. Copy task membership
        // before the cascade drops the old key, including trashed tasks.
        transaction.execute(
            "INSERT OR IGNORE INTO task_tags (task_id, tag_id) SELECT task_id, ?1 FROM task_tags WHERE tag_id = ?2",
            rusqlite::params![into_tag_id, from_tag_id],
        )?;
        transaction.execute("DELETE FROM tags WHERE id = ?", [from_tag_id])?;
        for note_id in affected {
            notes::reindex_note(transaction, &note_id)?;
        }
        Ok(())
    })
}

pub(super) fn ids_for(
    connection: &rusqlite::Connection,
    sql: &str,
    value: &str,
) -> DbResult<Vec<String>> {
    let mut statement = connection.prepare(sql)?;
    let ids = statement
        .query_map([value], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use std::sync::{atomic::AtomicBool, Arc, Mutex};

    use rusqlite::Connection;

    use super::*;
    use crate::db::migrations;
    use crate::db::model::CourseMeeting;

    fn store() -> Store {
        let connection = Connection::open_in_memory().expect("failed to open database");
        let store = Store {
            semantic_changes: Default::default(),
            notify: None,
            history: Default::default(),
            connection: Arc::new(Mutex::new(connection)),
            read_only: Arc::new(AtomicBool::new(false)),
        };
        migrations::run(&store).expect("failed to migrate");
        store
    }

    fn course(meetings: Vec<CourseMeeting>) -> Course {
        Course {
            id: "droit".into(),
            name: "Droit constitutionnel".into(),
            color: "#3478c7".into(),
            icon: "📘".into(),
            professor: None,
            semester: None,
            credits: None,
            schedule: None,
            order: 0,
            archived: false,
            created_at: "2026-09-01T08:00:00Z".into(),
            updated_at: "2026-09-01T08:00:00Z".into(),
            meetings,
            lecture_recording: "always".into(),
            lecture_notify: true,
        }
    }

    #[test]
    fn timetable_import_is_atomic_and_uses_the_durable_course_order() {
        use serde_json::json;
        let store = store();
        let now = "2026-09-10T12:00:00.000Z";
        upsert_course(&store, &course(vec![])).unwrap();
        let session = |id: &str| {
            json!({"status":"new","meeting":{
                "id":id,"weekdays":[3,1,1],"start":600,"end":690,
                "from":"2026-09-07","until":"2026-12-18","location":" Room 3 "
            }})
        };
        let new_course = Course {
            id: "new".into(),
            ..course(vec![])
        };
        let import = |target: &str| {
            serde_json::from_value(json!({
                "kind":"timetable","palette":["red","blue"],"groups":[
                    {"create":new_course,"sessions":[session("a")]},
                    {"target":target,"sessions":[session("b")]}
                ]
            }))
            .unwrap()
        };
        assert!(execute(&store, import("missing"), now).is_err());
        assert_eq!(list_courses(&store).unwrap().len(), 1);
        execute(&store, import("droit"), now).unwrap();
        let rows = list_courses(&store).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].color, "blue");
        assert_eq!(rows[1].meetings[0].weekdays, [1, 3]);
        assert_eq!(rows[0].meetings[0].location.as_deref(), Some("Room 3"));
        assert!(rows[0].lecture_notify);
    }

    #[test]
    fn vocabulary_command_resolves_spelling_and_keeps_creation_identity() {
        use notabene_core::command::{RecordCommand, RecordResult};
        let store = store();
        upsert_course(&store, &course(vec![])).unwrap();
        let write = |id: &str, spelling: &str, now: &str| {
            crate::db::command::execute(
                &store,
                RecordCommand::SetTerm {
                    id: id.into(),
                    course_id: "droit".into(),
                    term: spelling.into(),
                    status: "accepted".into(),
                    source: "user".into(),
                },
                now,
            )
            .unwrap()
        };
        let first = "2026-09-01T10:00:00.000Z";
        let later = "2026-09-02T10:00:00.000Z";
        write("first", "Ecole", first);
        write("second", "École", later);
        assert!(matches!(
            write("third", "École", later),
            RecordResult::Unchanged(_)
        ));
        let rows = crate::db::vocabulary::list_course_terms(&store, Some("droit")).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "first");
        assert_eq!(rows[0].term, "École");
        assert_eq!(rows[0].created_at, first);
    }

    #[test]
    fn organization_commands_resolve_and_reorder_against_durable_rows() {
        let store = store();
        let now = "2026-09-01T10:00:00.000Z";
        let create = |course| OrganizationCommand::CreateCourse {
            course,
            palette: vec!["#112233".into(), "#445566".into()],
        };
        execute(&store, create(course(vec![])), now).unwrap();
        let second = Course {
            id: "history".into(),
            ..course(vec![])
        };
        let added = execute(&store, create(second), now).unwrap();
        assert_eq!(added.courses[0].color, "#445566");
        assert_eq!(added.courses[0].order, 1);
        execute(
            &store,
            OrganizationCommand::ReorderCourses {
                ids: vec!["history".into(), "droit".into()],
            },
            now,
        )
        .unwrap();
        assert_eq!(list_courses(&store).unwrap()[0].id, "history");
        let tag = |id: &str, name: &str| Tag {
            id: id.into(),
            namespace: None,
            name: name.into(),
            color: "#112233".into(),
        };
        let result = execute(
            &store,
            OrganizationCommand::EnsureTags {
                tags: vec![tag("first", "École"), tag("second", "e\u{301}cole")],
            },
            now,
        )
        .unwrap();
        assert_eq!(result.tags.len(), 1);
        assert_eq!(result.resolved[1].id, "first");
        assert_eq!(list_tags(&store).unwrap().len(), 1);
    }

    #[test]
    fn a_course_keeps_its_timetable_and_lecture_preferences() {
        let store = store();
        let session = CourseMeeting {
            id: "m-1".into(),
            title: Some("Conférence « La corruption en France »".into()),
            weekdays: vec![1],
            start: 13 * 60 + 30,
            end: 14 * 60 + 30,
            location: Some("Auditorium".into()),
            from: "2026-11-30".into(),
            until: "2026-11-30".into(),
            skip: Vec::new(),
            template_id: None,
            import_key: Some("ics:edt-insp-1".into()),
        };
        upsert_course(&store, &course(vec![session])).expect("failed to write course");
        let read = list_courses(&store).expect("failed to read courses");
        let meeting = &read[0].meetings[0];
        assert_eq!(
            meeting.title.as_deref(),
            Some("Conférence « La corruption en France »")
        );
        assert_eq!(meeting.import_key.as_deref(), Some("ics:edt-insp-1"));
        assert_eq!(read[0].lecture_recording, "always");
        assert!(read[0].lecture_notify);
    }

    #[test]
    fn a_course_without_a_timetable_stores_null() {
        let store = store();
        upsert_course(&store, &course(Vec::new())).expect("failed to write course");
        let stored: Option<String> = store
            .with(|connection| {
                Ok(connection.query_row(
                    "SELECT meetings_json FROM courses WHERE id = 'droit'",
                    [],
                    |row| row.get(0),
                )?)
            })
            .expect("failed to read row");
        assert_eq!(stored, None);
        assert!(list_courses(&store).expect("failed to read")[0]
            .meetings
            .is_empty());
    }
}
