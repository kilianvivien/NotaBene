//! Notes that hold most of a question's telling words.
//!
//! Search wants every word, which a whole question never finds: no note holds
//! "why" and "does" and its subject. When nothing does, the small words are
//! left out, each other word counts for how rare it is, and a note has to hold
//! most of that. Needs no model, and is precise where a small one is vague.
use crate::db::{
    model::{NoteQuery, NoteSummary},
    notes, DbResult,
};
use rusqlite::{params_from_iter, types::Value, Connection};
use std::collections::{HashMap, HashSet};

/// The share of the question, by rarity, that a note has to hold. Set on the
/// development half of `src/lib/eval/accuracy.json` only: unrelated questions
/// reach 0.46 there, with a single word.
const MIN_SHARE: f64 = 0.55;
/// Rows further than this below the best share are left out.
const OF_BEST: f64 = 0.8;
/// Lookups per question.
const MAX_KEYS: usize = 24;

pub(super) fn search_in(
    db: &Connection,
    query: &NoteQuery,
    limit: usize,
) -> DbResult<Vec<NoteSummary>> {
    let Some(text) = super::query_text(query) else {
        return Ok(vec![]);
    };
    let mut keys = notabene_core::related::question_keys(text);
    keys.truncate(MAX_KEYS);
    if keys.is_empty() || limit == 0 || notes::any_match(db, query)? {
        return Ok(vec![]);
    }
    let (eligible, args) = notes::semantic_candidates(query)?;
    let total: f64 = db.query_row(
        &format!("SELECT count(*) FROM ({eligible})"),
        params_from_iter(&args),
        |row| row.get(0),
    )?;
    let mut stmt = db.prepare(&format!(
        "SELECT n.id FROM notes_fts JOIN notes n ON n.rowid=notes_fts.rowid
        WHERE notes_fts MATCH ? AND n.id IN ({eligible})"
    ))?;
    let mut found = Vec::new();
    for key in &keys {
        let mut binds = vec![Value::Text(format!("\"{key}\"*"))];
        binds.extend(args.iter().cloned());
        let ids: HashSet<String> = stmt
            .query_map(params_from_iter(binds), |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        found.push(ids);
    }
    let weights: Vec<_> = found
        .iter()
        .map(|ids| (1. + total / (1. + ids.len() as f64)).ln())
        .collect();
    let all: f64 = weights.iter().sum();
    let mut shares = HashMap::<&String, (f64, usize)>::new();
    for (ids, weight) in found.iter().zip(&weights) {
        for id in ids {
            let share = shares.entry(id).or_default();
            share.0 += weight / all;
            share.1 += 1;
        }
    }
    let mut rows: Vec<_> = shares
        .into_iter()
        .filter(|(_, (share, held))| *share >= MIN_SHARE && *held >= keys.len().min(2))
        .collect();
    rows.sort_by(|a, b| b.1 .0.total_cmp(&a.1 .0).then(a.0.cmp(b.0)));
    if let Some(best) = rows.first().map(|row| row.1 .0) {
        rows.retain(|row| row.1 .0 >= best * OF_BEST);
    }
    let ids: Vec<_> = rows
        .into_iter()
        .take(limit)
        .map(|(id, _)| id.clone())
        .collect();
    let any = keys.iter().map(|key| format!("\"{key}\"*"));
    let any = any.collect::<Vec<_>>().join(" OR ");
    let mut results = notes::summaries_by_id(db, &ids)?;
    results.sort_by_key(|row| ids.iter().position(|id| id == &row.id));
    for note in &mut results {
        note.semantic_block = Some(0);
        note.most_words = Some(true);
        note.snippet = db.query_row(
            "SELECT snippet(notes_fts, 1, '<mark>', '</mark>', ' … ', 32)
            FROM notes_fts WHERE notes_fts MATCH ?
            AND rowid=(SELECT rowid FROM notes WHERE id=?)",
            [&any, &note.id],
            |row| row.get(0),
        )?;
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use crate::db::{notes, Store};
    use serde_json::json;

    fn found(store: &Store, input: &str) -> Vec<(String, bool)> {
        let rows = notes::query_hybrid(store, input, 8, |_| None::<(&str, _)>).unwrap();
        let rows = rows.into_iter();
        rows.map(|row| (row.id, row.most_words == Some(true)))
            .collect()
    }

    #[test]
    fn a_whole_question_finds_the_note_that_holds_most_of_it() {
        let store = Store::open(&":memory:".into(), Default::default()).unwrap();
        let now = "2027-01-01T00:00:00Z";
        let rows: Vec<_> = [
            (
                "osmosis",
                "Water crosses a membrane towards the higher concentration.",
            ),
            ("keynes", "Output is set by effective demand."),
            (
                "contrat",
                "Le contrat se forme par l’échange des consentements.",
            ),
            ("cells", "Every cell has a membrane."),
        ]
        .iter()
        .map(|(id, text)| {
            let note: notabene_core::note::NewNote = serde_json::from_value(json!({
                "id": id, "title": id, "updatedAt": now,
                "doc": {"type":"doc","content":[
                    {"type":"paragraph","content":[{"type":"text","text":text}]}]}
            }))
            .unwrap();
            note.build(now).unwrap()
        })
        .collect();
        notes::upsert_many(&store, &rows).unwrap();

        let one = |id: &str, most: bool| vec![(id.to_owned(), most)];
        assert_eq!(
            found(&store, "Why does water cross the membrane?"),
            one("osmosis", true)
        );
        assert_eq!(
            found(
                &store,
                "Comment l'échange de consentements forme-t-il un contrat ?"
            ),
            one("contrat", true)
        );
        // Words alone find it: nothing is added.
        assert_eq!(found(&store, "effective demand"), one("keynes", false));
        // One common word is not most of a question.
        assert!(found(&store, "membrane potential of a nerve").is_empty());
        // Phrases and alternatives are kept as they are.
        assert!(found(&store, "\"why does water\" cross membrane").is_empty());
        assert!(found(&store, "why does water cross the membrane -concentration").is_empty());
    }
}
