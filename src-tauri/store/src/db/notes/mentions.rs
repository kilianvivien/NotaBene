//! Check every source before changing any. A failed edit rolls back both
//! the SQLite transaction and the staged undo history.
use super::{commit_edit, get_in, DbError, DbResult, Store};
use notabene_core::note::{batch::NoteBatchError, History, NoteEdit, NotePatch};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    source_id: String,
    target_id: String,
    base_updated_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Skipped<'a> {
    source_id: &'a str,
    target_id: &'a str,
    reason: &'static str,
}

impl Link {
    fn skip(&self, reason: &'static str) -> Skipped<'_> {
        Skipped {
            source_id: &self.source_id,
            target_id: &self.target_id,
            reason,
        }
    }
}

#[derive(Serialize, Default)]
pub struct Report<'a> {
    linked: usize,
    notes: usize,
    skipped: Vec<Skipped<'a>>,
}

pub fn apply<'a>(
    store: &Store,
    links: &'a [Link],
    run_id: Option<&str>,
    now: &str,
    mut snapshot_id: impl FnMut() -> String,
) -> DbResult<Result<Report<'a>, NoteBatchError>> {
    let mut groups: Vec<(&str, Vec<&Link>)> = Vec::new();
    for link in links {
        if link.source_id == link.target_id {
            return Ok(Err(NoteBatchError::InvalidInput));
        }
        if let Some((_, group)) = groups.iter_mut().find(|(id, _)| *id == link.source_id) {
            group.push(link);
        } else {
            groups.push((&link.source_id, vec![link]));
        }
    }
    store.tracked(crate::db::LibraryChange::Notes, |tx, history| {
        let mut report = Report::default();
        let mut sources = Vec::new();
        // Avoid retaining hundreds of full documents during preflight.
        let mut revisions =
            tx.prepare_cached("SELECT updated_at FROM notes WHERE id = ? AND trashed_at IS NULL")?;
        let mut titles =
            tx.prepare_cached("SELECT title FROM notes WHERE id = ? AND trashed_at IS NULL")?;
        for (id, group) in groups {
            let Some(base) = revisions
                .query_row([id], |row| row.get::<_, String>(0))
                .optional()?
            else {
                report
                    .skipped
                    .extend(group.iter().map(|link| link.skip("not_found")));
                continue;
            };
            if let Some(stale) = group.iter().find(|link| link.base_updated_at != base) {
                return Ok(Err(NoteBatchError::Conflict {
                    note_id: id.to_owned(),
                    expected_updated_at: stale.base_updated_at.clone(),
                    actual_updated_at: base,
                }));
            }
            sources.push((id, group));
        }
        for (id, group) in sources {
            let source = get_in(tx, id)?.ok_or_else(|| {
                DbError::Other("missing source inside mention transaction".into())
            })?;
            let mut doc = source.doc.clone();
            let before = report.linked;
            for link in group {
                let Some(title) = titles
                    .query_row([&link.target_id], |row| row.get::<_, String>(0))
                    .optional()?
                else {
                    report.skipped.push(link.skip("not_found"));
                    continue;
                };
                if notabene_core::mentions::link_first_mention(&mut doc, &link.target_id, &title) {
                    report.linked += 1;
                } else {
                    report.skipped.push(link.skip("not_in_one_run"));
                }
            }
            if report.linked == before {
                continue;
            }
            let edit = NoteEdit {
                note_id: source.id.clone(),
                base_updated_at: source.updated_at.clone(),
                patch: NotePatch {
                    doc: Some(doc),
                    ..Default::default()
                },
                history: History::Agent { cause: None },
                run_id: run_id.map(str::to_owned),
            };
            let plan = edit
                .plan(source.clone(), now)
                .map_err(DbError::Other)?
                .ok_or_else(|| DbError::Other("note changed inside mention transaction".into()))?;
            history.record_by(&source, &plan.note, run_id, plan.agent);
            commit_edit(tx, Some(plan), &snapshot_id(), &source.updated_at)?;
            report.notes += 1;
        }
        Ok(Ok(report))
    })
}
