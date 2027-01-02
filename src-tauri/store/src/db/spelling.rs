//! A typing mistake, and the word of the library that was probably meant.
//!
//! Only offered when a search finds nothing, and never applied here: what was
//! typed stays in the field until the student takes the correction. Words in
//! quotes are left exactly as they are.
use super::{model::NoteQuery, notes, semantic, DbResult, Store};
use notabene_core::{fold::search_fold, related};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Correction {
    /// The word as it was typed, and as the library writes it.
    pub from: String,
    pub to: String,
}

/// Shorter words have too many neighbours to guess from.
const MIN_LETTERS: usize = 4;
/// From this length, two mistakes still leave the word recognisable.
const LONG: usize = 8;

const INDEXES: [(&str, &str); 2] = [("notes_fts", "note_words"), ("pdf_fts", "page_words")];

pub fn corrections(store: &Store, query: &NoteQuery) -> DbResult<Vec<Correction>> {
    if query.scope.as_deref().is_some_and(|scope| scope != "live") {
        return Ok(vec![]);
    }
    // Plain words come without an expression.
    let free: Vec<&str> = match &query.text_expression {
        Some(expression) => {
            let terms = expression.groups.iter().flatten();
            terms
                .filter(|t| !t.phrase)
                .map(|t| t.text.as_str())
                .collect()
        }
        None => query.text.as_deref().into_iter().collect(),
    };
    let mut typed: Vec<&str> = free
        .into_iter()
        .flat_map(related::words)
        .filter(|word| word.chars().all(char::is_alphabetic) && word.chars().count() >= MIN_LETTERS)
        .collect();
    typed.dedup();
    if typed.is_empty() || typed.len() > 24 {
        return Ok(vec![]);
    }
    semantic::with_reader(store, |db| {
        if notes::any_match(db, query)? {
            return Ok(vec![]);
        }
        // Views of the indexes' own word lists. Nothing is stored, and they
        // end with the connection.
        for (index, words) in INDEXES {
            db.execute_batch(&format!(
                "CREATE VIRTUAL TABLE IF NOT EXISTS temp.{words} USING fts5vocab(main,{index},row)"
            ))?;
        }
        let mut unknown = Vec::new();
        for word in typed {
            let folded = search_fold(word);
            // Search matches the start of a word, so that is known too.
            let known: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM note_words WHERE term>=?1 AND term<?1||char(1114111))
                OR EXISTS(SELECT 1 FROM page_words WHERE term>=?1 AND term<?1||char(1114111))",
                [&folded],
                |row| row.get(0),
            )?;
            if !known {
                unknown.push((word, folded.chars().collect::<Vec<_>>()));
            }
        }
        if unknown.is_empty() {
            return Ok(vec![]);
        }
        let mut best: Vec<Option<(usize, bool, i64, String)>> = vec![None; unknown.len()];
        let mut stmt = db.prepare(
            "SELECT term,sum(doc) FROM (SELECT term,doc FROM note_words
            UNION ALL SELECT term,doc FROM page_words) GROUP BY term",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let term = row.get_ref(0)?.as_str().unwrap_or_default();
            let letters: Vec<char> = term.chars().collect();
            if letters.len() < MIN_LETTERS - 1 || !letters.iter().all(|c| c.is_alphabetic()) {
                continue;
            }
            for ((_, word), best) in unknown.iter().zip(&mut best) {
                let most = if word.len() < LONG { 1 } else { 2 };
                let Some(distance) = distance(word, &letters, most) else {
                    continue;
                };
                // Fewest mistakes, then the same first letter, then the word
                // found in the most notes.
                let found = (
                    distance,
                    word[0] != letters[0],
                    -row.get::<_, i64>(1)?,
                    term.to_owned(),
                );
                if best.as_ref().is_none_or(|best| found < *best) {
                    *best = Some(found);
                }
            }
        }
        let mut corrections = Vec::new();
        for ((word, _), best) in unknown.iter().zip(best) {
            if let Some((_, _, _, term)) = best {
                corrections.push(Correction {
                    from: (*word).to_owned(),
                    to: as_written(db, &term)?,
                });
            }
        }
        if corrections.is_empty() {
            return Ok(corrections);
        }
        // A correction that leads nowhere is no help.
        let corrected = corrected(query, &corrections);
        let helps = notes::any_match(db, &corrected)? || semantic::found_by_words(db, &corrected)?;
        Ok(if helps { corrections } else { vec![] })
    })
}

fn corrected(query: &NoteQuery, corrections: &[Correction]) -> NoteQuery {
    let correct = |text: &str| {
        corrections.iter().fold(text.to_owned(), |text, c| {
            text.replace(c.from.as_str(), &c.to)
        })
    };
    let mut query = query.clone();
    query.text = query.text.as_deref().map(correct);
    if let Some(expression) = &mut query.text_expression {
        for term in expression.groups.iter_mut().flatten() {
            if !term.phrase {
                term.text = correct(&term.text);
            }
        }
    }
    query
}

/// The index holds words without their accents. Take the spelling of a text
/// that has it.
fn as_written(db: &Connection, term: &str) -> DbResult<String> {
    let quoted = format!("\"{term}\"");
    let text: Option<String> = db
        .query_row(
            "SELECT title||' '||plain_text FROM notes_fts WHERE notes_fts MATCH ?1
            UNION ALL SELECT body FROM pdf_fts WHERE pdf_fts MATCH ?1 LIMIT 1",
            [&quoted],
            |row| row.get(0),
        )
        .optional()?;
    Ok(text
        .as_deref()
        .and_then(|text| related::words(text).find(|word| search_fold(word) == term))
        .map_or_else(|| term.to_owned(), str::to_lowercase))
}

/// Letters added, left out, changed or swapped with their neighbour, or
/// `None` when that is more than `most`.
fn distance(a: &[char], b: &[char], most: usize) -> Option<usize> {
    if a.len().abs_diff(b.len()) > most {
        return None;
    }
    let mut before = vec![0; b.len() + 1];
    let mut last: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut row = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            row[j] = (last[j - 1] + usize::from(a[i - 1] != b[j - 1]))
                .min(last[j] + 1)
                .min(row[j - 1] + 1);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                row[j] = row[j].min(before[j - 2] + 1);
            }
        }
        if row.iter().min().is_some_and(|least| *least > most) {
            return None;
        }
        before = std::mem::replace(&mut last, row);
    }
    last.pop().filter(|distance| *distance <= most)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn library(texts: &[(&str, &str)]) -> Store {
        let store = Store::open(&":memory:".into(), Default::default()).unwrap();
        let now = "2027-01-01T00:00:00Z";
        let rows: Vec<_> = texts
            .iter()
            .map(|(title, text)| {
                let note: notabene_core::note::NewNote = serde_json::from_value(json!({
                    "id": title, "title": title, "updatedAt": now,
                    "doc": {"type":"doc","content":[
                        {"type":"paragraph","content":[{"type":"text","text":text}]}]}
                }))
                .unwrap();
                note.build(now).unwrap()
            })
            .collect();
        notes::upsert_many(&store, &rows).unwrap();
        store
    }

    fn suggested(store: &Store, input: &str) -> Vec<(String, String)> {
        let parsed = notabene_core::search::parse(input);
        let query = NoteQuery {
            text: parsed.text,
            text_expression: parsed.text_expression,
            ..Default::default()
        };
        let found = corrections(store, &query).unwrap();
        found.into_iter().map(|c| (c.from, c.to)).collect()
    }

    #[test]
    fn a_mistake_is_corrected_from_the_words_of_the_library() {
        let store = library(&[
            (
                "Photosynthesis",
                "Chlorophyll absorbs light in the thylakoid.",
            ),
            (
                "Révolution",
                "La Déclaration des droits de l’homme, août 1789.",
            ),
        ]);
        let pair = |a: &str, b: &str| vec![(a.to_owned(), b.to_owned())];
        assert_eq!(
            suggested(&store, "photosyntehsis"),
            pair("photosyntehsis", "photosynthesis")
        );
        assert_eq!(
            suggested(&store, "chlorophyl ligth").len(),
            1,
            "the start of a word is known"
        );
        // With its accents back.
        assert_eq!(
            suggested(&store, "declaraton droits"),
            pair("declaraton", "déclaration")
        );
        // Also in a whole question, which no note holds word for word.
        assert_eq!(
            suggested(&store, "what absorbs lihgt in the tylakoid"),
            [
                ("lihgt".to_owned(), "light".to_owned()),
                ("tylakoid".into(), "thylakoid".into())
            ]
        );
    }

    #[test]
    fn nothing_is_suggested_for_what_is_quoted_found_short_or_unknown() {
        let store = library(&[("Photosynthesis", "Chlorophyll absorbs light.")]);
        for input in [
            "\"photosyntehsis\"",
            "photosynthesis",
            "photosyn",
            "ligt -light",
            "lgh",
            "kubernetes",
            // Corrected, these would still find nothing.
            "photosyntehsis history",
        ] {
            assert!(suggested(&store, input).is_empty(), "{input}");
        }
    }

    #[test]
    fn distance_counts_a_swap_once_and_gives_up_early() {
        let of = |a: &str, b: &str, most| {
            let letters = |s: &str| s.chars().collect::<Vec<_>>();
            distance(&letters(a), &letters(b), most)
        };
        assert_eq!(of("lihgt", "light", 1), Some(1));
        assert_eq!(of("lght", "light", 1), Some(1));
        assert_eq!(of("nacht", "light", 2), None);
        assert_eq!(of("light", "light", 0), Some(0));
    }
}
