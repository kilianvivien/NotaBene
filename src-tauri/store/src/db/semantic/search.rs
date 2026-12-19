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
    // The EN and FR models have very different cosine distributions.
    // Short queries and long passages keep the conservative floor.
    // English natural-language questions score lower against note prose
    // (semantic_search_development). Limit the weaker band to two results.
    let floor = match embedding.language.as_str() {
        "en" if query
            .text
            .as_deref()
            .is_some_and(|text| (5..=24).contains(&text.split_whitespace().count())) =>
        {
            0.42
        }
        "en" => 0.55,
        "fr" => 0.95,
        _ => return Ok(vec![]),
    };
    let (eligible, mut args) = notes::semantic_candidates(query)?;
    args.extend([
        Value::Text(super::index_key(model)),
        Value::Text(embedding.language.clone()),
        Value::Integer(i64::from(query.pdf_pages == Some(true))),
    ]);
    let mut stmt = db.prepare(&format!(
        "WITH eligible AS ({eligible})
        SELECT e.id, v.block, v.vector, p.id, p.attachment_id, p.page
        FROM semantic_vectors v JOIN semantic_sources s ON s.generation=v.source
        LEFT JOIN pdf_pages p ON p.id=s.page_id LEFT JOIN attachments a ON a.id=p.attachment_id
        JOIN eligible e ON e.id=coalesce(s.note_id,a.note_id)
        WHERE s.model=? AND v.language=? AND (s.page_id IS NULL OR ?)"
    ))?;
    let mut rows = stmt.query(params_from_iter(args))?;
    let mut best = HashMap::<String, Hit>::new();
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
        if !score.is_finite() || score < floor || (norm - 1.).abs() >= 0.001 {
            continue;
        }
        let id: String = row.get(0)?;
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
    if floor < 0.55 {
        let strong = ids.iter().take_while(|id| best[*id].score >= 0.55).count();
        ids.truncate(strong.max(2));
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
