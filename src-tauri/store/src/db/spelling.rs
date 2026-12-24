//! A word the library does hold, for one it does not.
//!
//! The candidates are the search index's own terms, so nothing is suggested
//! that a search could not find, and no dictionary is needed. The index stores
//! folded terms ("theoreme"); the spelling handed back is read from a note.
use super::{semantic::with_reader, DbResult, Store};
use notabene_core::fold::search_fold;
use rusqlite::{Connection, OptionalExtension};

/// A shorter word is one edit away from too many others.
const MIN_CHARS: usize = 4;
const MAX_CHARS: usize = 40;
const MAX_WORDS: usize = 8;

/// One answer per word: `None` when the library knows it (even as the start of
/// a longer word, as search does) or has nothing close.
pub fn suggest(store: &Store, words: &[String]) -> DbResult<Vec<Option<String>>> {
    let folded: Vec<_> = words
        .iter()
        .take(MAX_WORDS)
        .map(|word| {
            let word: Vec<char> = search_fold(word).chars().collect();
            ((MIN_CHARS..=MAX_CHARS).contains(&word.len())
                && word.iter().all(|c| c.is_alphabetic()))
            .then_some(word)
        })
        .collect();
    let mut found = vec![None; words.len()];
    if folded.iter().all(Option::is_none) {
        return Ok(found);
    }
    with_reader(store, |db| {
        db.execute_batch(
            "CREATE VIRTUAL TABLE IF NOT EXISTS temp.note_terms USING fts5vocab(main, notes_fts, row);
             CREATE VIRTUAL TABLE IF NOT EXISTS temp.page_terms USING fts5vocab(main, pdf_fts, row);",
        )?;
        for (word, answer) in folded.iter().zip(&mut found) {
            if let Some(word) = word {
                *answer = closest(db, word)?;
            }
        }
        // A library in memory has one connection, and keeps what is made on it.
        db.execute_batch("DROP TABLE temp.note_terms; DROP TABLE temp.page_terms;")?;
        Ok(found)
    })
}

fn closest(db: &Connection, word: &[char]) -> DbResult<Option<String>> {
    let text: String = word.iter().collect();
    for table in ["note_terms", "page_terms"] {
        let known: bool = db.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM temp.{table} WHERE term >= ?1 AND term < ?1 || char(1114111))"),
            [&text],
            |row| row.get(0),
        )?;
        if known {
            return Ok(None);
        }
    }
    let allowed = if word.len() < 8 { 1 } else { 2 };
    // Fewest edits, then the word the most notes use, then the alphabet.
    let mut best: Option<(usize, i64, String, &str)> = None;
    for table in ["note_terms", "page_terms"] {
        let mut terms = db.prepare(&format!(
            "SELECT term, doc FROM temp.{table} WHERE length(term) BETWEEN ? AND ?"
        ))?;
        let mut rows =
            terms.query([(word.len() - allowed) as i64, (word.len() + allowed) as i64])?;
        while let Some(row) = rows.next()? {
            let term = row.get_ref(0)?.as_str().unwrap_or_default();
            let Some(edits) = edits(word, term, allowed) else {
                continue;
            };
            let docs: i64 = row.get(1)?;
            if best
                .as_ref()
                .is_none_or(|(e, d, t, _)| (edits, -docs, term) < (*e, -*d, t.as_str()))
            {
                best = Some((edits, docs, term.to_owned(), table));
            }
        }
    }
    let Some((_, _, term, table)) = best else {
        return Ok(None);
    };
    let source = if table == "note_terms" {
        "SELECT title || ' ' || plain_text FROM notes_fts WHERE notes_fts MATCH ? LIMIT 1"
    } else {
        "SELECT body FROM pdf_fts WHERE pdf_fts MATCH ? LIMIT 1"
    };
    let body: Option<String> = db
        .query_row(source, [format!("\"{term}\"")], |row| row.get(0))
        .optional()?;
    Ok(Some(
        body.as_deref()
            .unwrap_or_default()
            .split(|c: char| !c.is_alphanumeric())
            .find(|written| search_fold(written) == term)
            .map_or(term, str::to_lowercase),
    ))
}

/// Insertions, deletions, substitutions and swapped neighbours, or `None` past
/// `allowed`.
fn edits(word: &[char], term: &str, allowed: usize) -> Option<usize> {
    let term: Vec<char> = term.chars().collect();
    if !term.iter().all(|c| c.is_alphabetic()) {
        return None;
    }
    let mut before = vec![0; term.len() + 1];
    let mut last: Vec<usize> = (0..=term.len()).collect();
    for i in 1..=word.len() {
        let mut row = vec![i; term.len() + 1];
        for j in 1..=term.len() {
            let differs = usize::from(word[i - 1] != term[j - 1]);
            row[j] = (last[j - 1] + differs).min(last[j] + 1).min(row[j - 1] + 1);
            if i > 1 && j > 1 && word[i - 1] == term[j - 2] && word[i - 2] == term[j - 1] {
                row[j] = row[j].min(before[j - 2] + 1);
            }
        }
        if row.iter().all(|&cost| cost > allowed) {
            return None;
        }
        before = std::mem::replace(&mut last, row);
    }
    last.last().copied().filter(|&cost| cost <= allowed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::notes;

    fn library(path: std::path::PathBuf) -> Store {
        let store = Store::open(&path, Default::default()).unwrap();
        let now = "2026-12-18T00:00:00Z";
        let rows: Vec<_> = [
            ("Théorème spectral", "Un vecteur propre garde sa direction."),
            ("Eigenvectors", "An eigenvector keeps its direction. Form follows."),
            ("Forms", "From here, every form is quadratic. Form."),
        ]
        .iter()
        .enumerate()
        .map(|(i, (title, body))| {
            let input: notabene_core::note::NewNote = serde_json::from_value(serde_json::json!({
                "id": format!("n{i}"), "title": title, "updatedAt": now,
                "doc": {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":body}]}]}
            }))
            .unwrap();
            input.build(now).unwrap()
        })
        .collect();
        notes::upsert_many(&store, &rows).unwrap();
        store
    }

    #[test]
    fn suggests_only_what_the_library_holds_and_spells_it_as_written() {
        // A file is read through a read-only connection, which must still be
        // able to make the temporary lookup tables.
        let directory =
            std::env::temp_dir().join(format!("notabene-spelling-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        suggests(&library(directory.join("words.sqlite")));
        std::fs::remove_dir_all(directory).unwrap();
        suggests(&library(":memory:".into()));
    }

    fn suggests(store: &Store) {
        let ask = |word: &str| suggest(store, &[word.into()]).unwrap().remove(0);
        assert_eq!(ask("eigenvetcor").as_deref(), Some("eigenvector"));
        assert_eq!(ask("Theorme").as_deref(), Some("théorème"));
        assert_eq!(ask("vectuer").as_deref(), Some("vecteur"));
        // One edit from both: the word more notes use wins.
        assert_eq!(ask("forn").as_deref(), Some("form"));
        // Known, known as a prefix, too short, too far, not a word.
        for known in ["Théorème", "eigenv", "frm", "photosynthesis", "h2so4"] {
            assert_eq!(ask(known), None, "{known}");
        }
        // Twice on one library: the lookup tables do not outlive the call.
        assert_eq!(
            suggest(store, &["spectrla".into(), "direction".into()]).unwrap(),
            [Some("spectral".into()), None]
        );
    }

    #[test]
    fn counts_edits_as_a_typist_makes_them() {
        let count = |a: &str, b: &str| edits(&a.chars().collect::<Vec<_>>(), b, 2);
        assert_eq!(count("energy", "energy"), Some(0));
        assert_eq!(count("enregy", "energy"), Some(1));
        assert_eq!(count("enery", "energy"), Some(1));
        assert_eq!(count("ennergi", "energy"), Some(2));
        assert_eq!(count("force", "energy"), None);
    }
}
