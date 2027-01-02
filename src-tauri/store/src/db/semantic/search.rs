use super::{valid, Embedding};
use crate::db::{
    model::{NoteQuery, NoteSummary, PdfHit},
    notes, DbResult, Store,
};
use rusqlite::{params_from_iter, types::Value, Connection, OpenFlags};
use std::collections::HashMap;

/// Preserve literal phrases, Boolean alternatives and explicit non-live views.
pub fn query_text(query: &NoteQuery) -> Option<&str> {
    if query.scope.as_deref().is_some_and(|s| s != "live")
        || query.text_match.as_deref() == Some("any")
    {
        return None;
    }
    if let Some(expr) = &query.text_expression {
        if expr.groups.len() != 1
            || expr.groups[0].is_empty()
            || expr.groups[0].iter().any(|term| term.phrase)
        {
            return None;
        }
    }
    let text = query.text.as_deref()?.trim();
    (text.len() <= 4096 && text.chars().filter(|c| c.is_alphabetic()).take(3).count() == 3)
        .then_some(text)
}

// A full vector scan must not hold the editor's connection. File libraries
// use a short-lived WAL reader. In-memory tests share their sole connection.
pub(crate) fn with_reader<T>(
    store: &Store,
    work: impl FnOnce(&Connection) -> DbResult<T>,
) -> DbResult<T> {
    let path = store.with(|db| Ok(db.path().filter(|p| !p.is_empty()).map(str::to_owned)))?;
    if let Some(path) = path {
        let reader = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        work(&reader)
    } else {
        store.with(work)
    }
}

pub fn search(
    store: &Store,
    query: &NoteQuery,
    model: &str,
    embedding: &Embedding,
) -> DbResult<Vec<NoteSummary>> {
    with_reader(store, |db| {
        let tx = db.unchecked_transaction()?;
        let results = search_in(
            &tx,
            query,
            model,
            embedding,
            query.limit.unwrap_or(8).clamp(0, 8) as usize,
        )?;
        tx.commit()?;
        Ok(results)
    })
}

struct Hit {
    score: f32,
    ordinal: u32,
    page: Option<(i64, PdfHit)>,
}

pub(crate) fn search_in(
    db: &Connection,
    query: &NoteQuery,
    model: &str,
    embedding: &Embedding,
    limit: usize,
) -> DbResult<Vec<NoteSummary>> {
    if query_text(query).is_none() || !valid(&embedding.vector) || limit == 0 {
        return Ok(vec![]);
    }
    let words = query
        .text
        .as_deref()
        .map_or(0, |text| text.split_whitespace().count());
    let Some(cutoff) = super::cutoff::of(model, &embedding.language, words) else {
        return Ok(vec![]);
    };
    let (eligible, mut args) = notes::semantic_candidates(query)?;
    args.extend([
        Value::Text(super::index_key(model)),
        Value::Text(super::stored_language(&embedding.language).to_owned()),
        Value::Integer(i64::from(query.pdf_pages == Some(true))),
    ]);
    // The median is the library's, not that of a course the search is limited
    // to, whose notes may all be about the question.
    let join = if cutoff.lift.is_some() { "LEFT" } else { "" };
    let mut stmt = db.prepare(&format!(
        "WITH eligible AS ({eligible})
        SELECT e.id, v.block, v.vector, p.id, p.attachment_id, p.page, coalesce(s.note_id,a.note_id)
        FROM semantic_vectors v JOIN semantic_sources s ON s.generation=v.source
        LEFT JOIN pdf_pages p ON p.id=s.page_id LEFT JOIN attachments a ON a.id=p.attachment_id
        {join} JOIN eligible e ON e.id=coalesce(s.note_id,a.note_id)
        WHERE s.model=? AND v.language=? AND (s.page_id IS NULL OR ?)"
    ))?;
    let mut rows = stmt.query(params_from_iter(args))?;
    let mut best = HashMap::<String, Hit>::new();
    let mut everywhere = HashMap::<String, f32>::new();
    while let Some(row) = rows.next()? {
        let Ok(bytes) = row.get_ref(2)?.as_blob() else {
            continue;
        };
        if bytes.len() != embedding.vector.len() * 4 {
            continue;
        }
        let mut score = 0.;
        let mut norm = 0.;
        for (x, chunk) in embedding.vector.iter().zip(bytes.chunks_exact(4)) {
            let y = f32::from_le_bytes(chunk.try_into().unwrap());
            norm += y * y;
            score += x * y;
        }
        if !score.is_finite() || (norm - 1.).abs() >= 0.001 {
            continue;
        }
        if cutoff.lift.is_some() {
            let top = everywhere.entry(row.get(6)?).or_insert(score);
            *top = top.max(score);
        } else if score < cutoff.floor {
            continue;
        }
        let Some(id) = row.get::<_, Option<String>>(0)? else {
            continue;
        };
        let ordinal: u32 = row.get(1)?;
        let page = match row.get::<_, Option<i64>>(3)? {
            Some(page_id) => Some((
                page_id,
                PdfHit {
                    attachment_id: row.get(4)?,
                    page: row.get(5)?,
                },
            )),
            None => None,
        };
        let hit = Hit {
            score,
            ordinal,
            page,
        };
        let tie = |h: &Hit| (h.page.as_ref().map(|(id, _)| *id), h.ordinal);
        if best
            .get(&id)
            .is_none_or(|old| score > old.score || (score == old.score && tie(&hit) < tie(old)))
        {
            best.insert(id, hit);
        }
    }
    let mut ids: Vec<_> = best.keys().cloned().collect();
    ids.sort_by(|a, b| best[b].score.total_cmp(&best[a].score).then(a.cmp(b)));
    if let Some(top) = ids.first().map(|id| best[id].score) {
        if let Some(lift) = cutoff.lift {
            let mut scores: Vec<_> = everywhere.into_values().collect();
            let least = if scores.len() < super::cutoff::MIN_BASELINE {
                cutoff.floor
            } else {
                let middle = scores.len() / 2;
                *scores.select_nth_unstable_by(middle, f32::total_cmp).1 + lift
            };
            if top < least {
                return Ok(vec![]);
            }
        }
        let close = ids.iter().enumerate().take_while(|(at, id)| {
            let score = best[*id].score;
            score >= top - cutoff.margin && (*at < cutoff.weak_rows || score >= cutoff.strong)
        });
        let close = close.count();
        ids.truncate(close);
    }
    ids.truncate(limit.min(8));
    let mut results = notes::summaries_by_id(db, &ids)?;
    results.sort_by_key(|row| ids.iter().position(|id| id == &row.id));
    for note in &mut results {
        let hit = best.remove(&note.id).unwrap();
        note.semantic_block = Some(0);
        if let Some((id, page)) = hit.page {
            let body: String = db.query_row(
                "SELECT substr(body,1,12800) FROM pdf_fts WHERE rowid=?",
                [id],
                |row| row.get(0),
            )?;
            note.snippet = notabene_core::related::page_excerpts(&body)
                .nth(hit.ordinal as usize)
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect();
            note.pdf_hit = Some(page);
        } else if let Some(source) = notes::get_in(db, &note.id)? {
            if let Some((anchor, text)) =
                notabene_core::related::semantic_excerpts(&source.title, &source.doc)
                    .into_iter()
                    .filter(|(_, text)| !text.trim().is_empty())
                    .nth(hit.ordinal as usize)
            {
                note.semantic_block = Some(anchor as u32);
                note.snippet = text.chars().take(200).collect();
            }
        }
    }
    Ok(results)
}
