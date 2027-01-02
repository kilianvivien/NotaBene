//! Which notes are close in meaning, for the graph.
//!
//! A note is its first passage — the title and opening that *Related notes*
//! scores too, so both read the same vector. Only notes in the same language
//! are compared: the English and French models do not share a scale.
//!
//! There is no absolute floor. Query-to-passage search needs 0.55 in English
//! and 0.95 in French, so a fixed cut-off for note-to-note would be wrong for
//! one of them and arbitrary for both. Instead a pair has to stand out from
//! the library it is in: well above the usual similarity between two of its
//! notes, and among the few closest for one of the pair. A library of notes
//! that are all alike then yields few lines, which is the honest answer.
use super::{index_key, valid, with_reader};
use crate::db::{
    model::{MeaningGraph, MeaningPair},
    DbResult, Store,
};
use notabene_core::related::{Related, MAX_RELATED};
use rusqlite::Connection;
use std::collections::{HashMap, HashSet};

/// Closest notes kept per note, before the pair test.
const PER_NOTE: usize = 3;
/// How far above the library's mean similarity a pair must be, in standard
/// deviations of that similarity.
const MARGIN_SIGMAS: f32 = 1.5;
/// Fewer notes than this in a language give no meaningful mean.
const MIN_NOTES: usize = 4;
/// The most pairs one read returns, strongest first. With three per note
/// this is reached only past a few thousand notes, where the graph itself
/// stops drawing everything (`NODE_CEILING`).
const MAX_PAIRS: usize = 8_000;

struct NoteVector {
    id: String,
    language: String,
    vector: Vec<f32>,
}

/// Notes that may be compared, and how many were read of how many there are.
fn readable(db: &Connection, model: &str) -> DbResult<(Vec<NoteVector>, u32, u32)> {
    let mut stmt = db.prepare(
        // Only documents that could be a transcript are parsed: one that
        // holds a wiki link and either provenance phrase. A superset —
        // the core's rule is what decides.
        "SELECT n.id, s.model, v.language, v.vector,
            CASE WHEN instr(n.doc_json, '\"wikiLink\"') > 0
                  AND (instr(n.doc_json, 'Transcript of') > 0
                    OR instr(n.doc_json, 'Transcription de') > 0)
                 THEN n.doc_json END
        FROM notes n
        LEFT JOIN semantic_sources s ON s.note_id = n.id
        LEFT JOIN semantic_vectors v ON v.source = s.generation AND v.block = 0
        WHERE n.trashed_at IS NULL AND n.archived = 0",
    )?;
    let key = index_key(model);
    let mut rows = stmt.query([])?;
    let mut notes = Vec::new();
    let (mut indexed, mut total) = (0u32, 0u32);
    while let Some(row) = rows.next()? {
        total += 1;
        let id: String = row.get(0)?;
        if row.get::<_, Option<String>>(1)?.as_deref() != Some(key.as_str()) {
            continue;
        }
        indexed += 1;
        if let Some(doc) = row.get::<_, Option<String>>(4)? {
            let transcript = notabene_core::doc::parse_json(&doc)
                .is_ok_and(|value| notabene_core::related::is_transcript_note(&value));
            if transcript {
                continue;
            }
        }
        let (Some(language), Some(bytes)) = (
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<Vec<u8>>>(3)?,
        ) else {
            continue;
        };
        if bytes.len() % 4 != 0 || bytes.len() > 4096 * 4 {
            continue;
        }
        let vector: Vec<f32> = bytes
            .chunks_exact(4)
            .map(|chunk| f32::from_le_bytes(chunk.try_into().unwrap()))
            .collect();
        if valid(&vector) {
            // One of these models reads every language on one scale.
            let one = super::cutoff::multilingual(model);
            notes.push(NoteVector {
                id,
                language: if one { String::new() } else { language },
                vector,
            });
        }
    }
    Ok((notes, indexed, total))
}

/// Related notes that no shared word explains. Unlike the graph, which reads
/// every pair, one note has only its own scores to say what is usual for it.
/// The bar is where the best of as many unrelated notes would be expected,
/// so it rises with the library. Set on the development half of
/// `src/lib/eval/accuracy.json` only.
pub fn close_to(store: &Store, model: &str, note_id: &str) -> DbResult<Vec<Related>> {
    /// Fewer notes than this do not say what is usual.
    const MIN_OTHERS: usize = 12;
    const LEAST_SIGMAS: f32 = 2.5;
    with_reader(store, |db| {
        let (notes, ..) = readable(db, model)?;
        let Some(note) = notes.iter().find(|note| note.id == note_id) else {
            return Ok(vec![]);
        };
        let mut scores: Vec<_> = notes
            .iter()
            .filter(|other| other.id != note.id && other.language == note.language)
            .filter(|other| other.vector.len() == note.vector.len())
            .map(|other| (dot(&note.vector, &other.vector), &other.id))
            .collect();
        if scores.len() < MIN_OTHERS {
            return Ok(vec![]);
        }
        let count = scores.len() as f32;
        let mean = scores.iter().map(|(score, _)| score).sum::<f32>() / count;
        let spread = scores.iter().map(|(s, _)| (s - mean).powi(2)).sum::<f32>() / count;
        let bar = mean + (2. * count.ln()).sqrt().max(LEAST_SIGMAS) * spread.sqrt();
        scores.retain(|(score, _)| *score >= bar && *score > mean);
        scores.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(b.1)));
        scores.truncate(MAX_RELATED);
        let mut stmt = db.prepare("SELECT title,course_id FROM notes WHERE id=?")?;
        let related = scores.into_iter().map(|(_, id)| {
            stmt.query_row([id], |row| {
                Ok(Related {
                    note_id: id.clone(),
                    title: row.get(0)?,
                    course_id: row.get(1)?,
                    terms: vec![],
                    via: None,
                    close: true,
                })
            })
        });
        Ok(related.collect::<rusqlite::Result<_>>()?)
    })
}

pub fn neighbours(store: &Store, model: &str) -> DbResult<MeaningGraph> {
    with_reader(store, |db| {
        let (notes, indexed, total) = readable(db, model)?;
        let mut links = Vec::new();
        let mut statement =
            db.prepare("SELECT source_id, target_id FROM note_links WHERE target_id IS NOT NULL")?;
        for pair in statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })? {
            links.push(pair?);
        }

        let mut by_language: HashMap<&str, Vec<&NoteVector>> = HashMap::new();
        for note in &notes {
            by_language.entry(&note.language).or_default().push(note);
        }
        let mut languages: Vec<_> = by_language.into_iter().collect();
        languages.sort_by(|a, b| a.0.cmp(b.0));
        let mut pairs = Vec::new();
        for (_, group) in languages {
            pairs.extend(close_pairs(&group, &links));
        }
        pairs.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| a.source_id.cmp(&b.source_id))
                .then_with(|| a.target_id.cmp(&b.target_id))
        });
        pairs.truncate(MAX_PAIRS);
        Ok(MeaningGraph {
            pairs,
            indexed,
            total,
        })
    })
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Two passes over every pair, holding nothing per pair: the first measures
/// the library (mean and spread, Welford's way), the second keeps each
/// note's few closest above the bar. Memory stays proportional to the notes,
/// not to their square.
fn close_pairs(group: &[&NoteVector], links: &[(String, String)]) -> Vec<MeaningPair> {
    let n = group.len();
    if n < MIN_NOTES {
        return vec![];
    }
    let position: HashMap<&str, usize> = group
        .iter()
        .enumerate()
        .map(|(index, note)| (note.id.as_str(), index))
        .collect();
    // Linked pairs are out: a line already says they belong together.
    let linked: HashSet<(usize, usize)> = links
        .iter()
        .filter_map(|(a, b)| {
            let (a, b) = (*position.get(a.as_str())?, *position.get(b.as_str())?);
            Some((a.min(b), a.max(b)))
        })
        .collect();
    let comparable = |i: usize, j: usize| {
        group[i].vector.len() == group[j].vector.len() && !linked.contains(&(i, j))
    };

    let (mut count, mut mean, mut squares) = (0f64, 0f64, 0f64);
    for i in 0..n {
        for j in i + 1..n {
            if !comparable(i, j) {
                continue;
            }
            let score = f64::from(dot(&group[i].vector, &group[j].vector));
            if !score.is_finite() {
                continue;
            }
            count += 1.0;
            let delta = score - mean;
            mean += delta / count;
            squares += delta * (score - mean);
        }
    }
    if count < 2.0 {
        return vec![];
    }
    let spread = (squares / count).sqrt();
    if spread <= f64::from(f32::EPSILON) {
        return vec![];
    }
    let floor = (mean + f64::from(MARGIN_SIGMAS) * spread) as f32;

    // Each note's closest few, kept sorted, strongest first.
    let mut nearest: Vec<Vec<(f32, usize)>> = vec![Vec::with_capacity(PER_NOTE + 1); n];
    let mut offer = |at: usize, score: f32, other: usize| {
        let list = &mut nearest[at];
        let place = list
            .iter()
            .position(|&(s, o)| score > s || (score == s && other < o))
            .unwrap_or(list.len());
        if place < PER_NOTE {
            list.insert(place, (score, other));
            list.truncate(PER_NOTE);
        }
    };
    for i in 0..n {
        for j in i + 1..n {
            if !comparable(i, j) {
                continue;
            }
            let score = dot(&group[i].vector, &group[j].vector);
            if score.is_finite() && score >= floor {
                offer(i, score, j);
                offer(j, score, i);
            }
        }
    }

    let mut kept: HashMap<(usize, usize), f32> = HashMap::new();
    for (i, list) in nearest.iter().enumerate() {
        for &(score, j) in list {
            kept.insert((i.min(j), i.max(j)), score);
        }
    }
    kept.into_iter()
        .map(|((i, j), score)| {
            let (source, target) = if group[i].id <= group[j].id {
                (i, j)
            } else {
                (j, i)
            };
            MeaningPair {
                source_id: group[source].id.clone(),
                target_id: group[target].id.clone(),
                score,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::semantic::{pending, prepare, publish, Embedding};

    /// Notes titled by their angle on the unit circle, in one language.
    fn library(notes: &[(&str, &str, f32)]) -> Store {
        let store = Store::open(&":memory:".into(), Default::default()).unwrap();
        store
            .with(|db| {
                for (id, _, _) in notes {
                    db.execute(
                        "INSERT INTO notes(id,title,doc_json,created_at,updated_at)
                        VALUES(?1,?1,'{\"type\":\"doc\",\"content\":[]}',
                        '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                        [id],
                    )?;
                }
                Ok(())
            })
            .unwrap();
        prepare(&store, "m").unwrap();
        let sources = pending(&store).unwrap();
        let vectors: Vec<_> = sources
            .iter()
            .flat_map(|source| source.passages.iter())
            .map(|(_, text)| {
                let (_, language, degrees) = notes.iter().find(|(id, _, _)| id == text).unwrap();
                let radians = degrees.to_radians();
                Some(Embedding {
                    language: (*language).into(),
                    vector: vec![radians.cos(), radians.sin()],
                })
            })
            .collect();
        publish(&store, "m", &sources, &vectors).unwrap();
        store
    }

    fn pairs(graph: &MeaningGraph) -> Vec<(&str, &str)> {
        let mut pairs: Vec<_> = graph
            .pairs
            .iter()
            .map(|pair| (pair.source_id.as_str(), pair.target_id.as_str()))
            .collect();
        pairs.sort();
        pairs
    }

    const SIX: [(&str, &str, f32); 6] = [
        ("a", "en", 0.),
        ("b", "en", 8.),
        ("c", "en", 90.),
        ("d", "en", 97.),
        ("e", "en", 200.),
        ("f", "en", 290.),
    ];

    #[test]
    fn only_pairs_that_stand_out_from_the_library_are_close() {
        let store = library(&SIX);
        let graph = neighbours(&store, "m").unwrap();
        assert_eq!(pairs(&graph), [("a", "b"), ("c", "d")]);
        assert_eq!((graph.indexed, graph.total), (6, 6));
    }

    #[test]
    fn linked_notes_are_not_offered_again() {
        let store = library(&SIX);
        store
            .with(|db| {
                db.execute(
                    "INSERT INTO note_links(source_id,target_id,target_title) VALUES('b','a','a')",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        assert_eq!(pairs(&neighbours(&store, "m").unwrap()), [("c", "d")]);
    }

    #[test]
    fn languages_are_never_compared_and_small_groups_say_nothing() {
        let mut notes = SIX.to_vec();
        notes.push(("g", "fr", 0.));
        let graph = neighbours(&library(&notes), "m").unwrap();
        assert!(graph
            .pairs
            .iter()
            .all(|pair| pair.source_id != "g" && pair.target_id != "g"));
    }

    #[test]
    fn a_transcript_is_on_neither_side() {
        let store = library(&SIX);
        let transcript = serde_json::json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [
                    { "type": "text", "text": "Transcript of " },
                    { "type": "wikiLink", "attrs": { "noteId": "b", "title": "b" } }
                ]
            }]
        });
        store
            .with(|db| {
                db.execute(
                    "UPDATE notes SET doc_json=? WHERE id='a'",
                    [transcript.to_string()],
                )?;
                Ok(())
            })
            .unwrap();
        // The edit queued the note again; read it with the same vector it had,
        // so only the document's being a transcript can keep it out.
        let sources = pending(&store).unwrap();
        let vectors: Vec<_> = sources
            .iter()
            .flat_map(|source| source.passages.iter())
            .map(|_| {
                Some(Embedding {
                    language: "en".into(),
                    vector: vec![1., 0.],
                })
            })
            .collect();
        assert!(!vectors.is_empty());
        publish(&store, "m", &sources, &vectors).unwrap();
        let graph = neighbours(&store, "m").unwrap();
        assert_eq!(graph.indexed, 6);
        assert_eq!(pairs(&graph), [("c", "d")]);
    }

    #[test]
    fn unread_notes_are_counted_as_waiting() {
        let store = library(&SIX);
        store
            .with(|db| {
                db.execute(
                    "INSERT INTO notes(id,title,doc_json,created_at,updated_at)
                    VALUES('new','new','{\"type\":\"doc\",\"content\":[]}',
                    '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let graph = neighbours(&store, "m").unwrap();
        assert_eq!((graph.indexed, graph.total), (6, 7));
        assert_eq!(neighbours(&store, "other").unwrap().indexed, 0);
    }
}
