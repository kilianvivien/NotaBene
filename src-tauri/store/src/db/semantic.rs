//! Rebuildable on-device sentence index. The queue lives in the same
//! transaction as the source, but extraction and inference hold no DB lock.
mod cutoff;
mod neighbours;
mod search;
mod words;
use super::{DbError, DbResult, Store};
pub use cutoff::{CONTEXTUAL, E5, MISTRAL};
pub use neighbours::{close_to, neighbours};
use rusqlite::{params, OptionalExtension};
pub(super) use search::{found_by_words, supplements_in, with_reader};
pub use search::{query_text, supplements};
use sha2::{Digest, Sha256};
use std::sync::atomic::Ordering;

pub struct Source {
    generation: i64,
    /// What the whole text is written in, for passages too short to tell.
    pub language: Option<&'static str>,
    pub passages: Vec<(usize, String)>,
}

/// The language of a vector whose model reads every language on one scale.
pub const ANY_LANGUAGE: &str = "mul";

/// The column predates the multilingual models, and its CHECK knows only the
/// two of Apple's. Widening it needs a schema bump, which would make the
/// library read-only in 2.0 for the sake of a cache. An index holds one
/// model's vectors, so the column never has to tell the two uses apart.
fn stored_language(language: &str) -> &str {
    if language == ANY_LANGUAGE {
        "en"
    } else {
        language
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Embedding {
    pub language: String,
    pub vector: Vec<f32>,
}

fn valid(vector: &[f32]) -> bool {
    (1..=4096).contains(&vector.len())
        && (vector.iter().map(|x| x * x).sum::<f32>() - 1.).abs() < 0.001
}

// Cache writes emit no library events. Count them while holding the same
// connection lock used by transfer::revision, including rolled-back changes.
fn cache_write<T>(
    store: &Store,
    work: impl FnOnce(&rusqlite::Transaction) -> DbResult<T>,
) -> DbResult<T> {
    store.ensure_writable()?;
    store.with(|db| {
        store.ensure_writable()?;
        let before = db.total_changes();
        let result = (|| {
            let tx = db.unchecked_transaction()?;
            let result = work(&tx)?;
            tx.commit()?;
            Ok(result)
        })();
        store
            .semantic_changes
            .fetch_add(db.total_changes() - before, Ordering::Relaxed);
        result
    })
}

// Invalidate older caches whose block column stored a document anchor.
// The new index stores passage ordinals, including later windows of one block.
fn index_key(model: &str) -> String {
    format!("passages-v2/{model}")
}

pub fn prepare(store: &Store, model: &str) -> DbResult<()> {
    let model = index_key(model);
    cache_write(store, |tx| {
        tx.execute(
            "DELETE FROM semantic_vectors WHERE source IN
            (SELECT generation FROM semantic_sources WHERE model != ?)",
            [&model],
        )?;
        tx.execute(
            "UPDATE semantic_sources SET model=NULL WHERE model != ?",
            [&model],
        )?;
        Ok(())
    })
}

/// Notes this model has read, of those there are to read.
pub fn progress(store: &Store, model: Option<&str>) -> DbResult<(u32, u32)> {
    store.with(|db| {
        Ok(db.query_row(
            "SELECT count(CASE WHEN s.model=? THEN 1 END), count(*)
            FROM semantic_sources s JOIN notes n ON n.id=s.note_id
            WHERE n.trashed_at IS NULL",
            [model.map(index_key)],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    })
}

/// Notes this model has read without being able to use any of their text:
/// another language, or nothing written. Only their words can be found.
pub fn unusable(store: &Store, model: Option<&str>) -> DbResult<u32> {
    store.with(|db| {
        Ok(db.query_row(
            "SELECT count(*) FROM semantic_sources s JOIN notes n ON n.id=s.note_id
            WHERE n.trashed_at IS NULL AND s.model=? AND (n.title!='' OR n.plain_text!='')
            AND NOT EXISTS(SELECT 1 FROM semantic_vectors v WHERE v.source=s.generation)",
            [model.map(index_key)],
            |row| row.get(0),
        )?)
    })
}

/// What is left to read. The Trash waits until it is restored: a hosted model
/// must not be sent what the student threw away.
pub fn pending(store: &Store) -> DbResult<Vec<Source>> {
    store.ensure_writable()?;
    let rows = store.with(|db| {
        let mut stmt = db.prepare(
            "SELECT s.generation, n.title, n.doc_json,
            (SELECT substr(body,1,12800) FROM pdf_fts WHERE rowid=s.page_id)
            FROM semantic_sources s LEFT JOIN notes n ON n.id=s.note_id
            LEFT JOIN pdf_pages p ON p.id=s.page_id
            LEFT JOIN attachments a ON a.id=p.attachment_id
            LEFT JOIN notes o ON o.id=coalesce(s.note_id,a.note_id)
            WHERE s.model IS NULL AND o.trashed_at IS NULL ORDER BY s.generation DESC LIMIT 32",
        )?;
        let mut rows = stmt.query([])?;
        let mut result = Vec::new();
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            let doc: Option<String> = row.get(2)?;
            bytes += doc.as_ref().map_or(0, String::len);
            result.push((
                row.get(0)?,
                row.get::<_, Option<String>>(1)?,
                doc,
                row.get::<_, Option<String>>(3)?,
            ));
            if bytes >= 1024 * 1024 {
                break;
            }
        }
        Ok(result)
    })?;
    let mut batch = Vec::new();
    let mut count = 0;
    for (generation, title, doc, page) in rows {
        let mut passages = match doc {
            Some(doc) => notabene_core::doc::parse_json(&doc)
                .map(|value| {
                    notabene_core::related::semantic_excerpts(
                        title.as_deref().unwrap_or_default(),
                        &value,
                    )
                })
                .unwrap_or_default(),
            None => notabene_core::related::page_excerpts(page.as_deref().unwrap_or_default())
                .map(|text| (0, text.to_owned()))
                .collect(),
        };
        passages.retain(|(_, text)| !text.trim().is_empty());
        count += passages.len();
        let whole: Vec<_> = passages.iter().map(|(_, text)| text.as_str()).collect();
        batch.push(Source {
            generation,
            language: notabene_core::related::language(&whole.join(" ")),
            passages,
        });
        if count >= 32 {
            break;
        }
    }
    Ok(batch)
}

/// A missing vector means unsupported language or empty model input. A
/// malformed response never marks any member of the batch complete.
pub fn publish(
    store: &Store,
    model: &str,
    sources: &[Source],
    vectors: &[Option<Embedding>],
) -> DbResult<()> {
    if vectors.len() != sources.iter().map(|s| s.passages.len()).sum::<usize>()
        || vectors.iter().flatten().any(|e| {
            !matches!(e.language.as_str(), "en" | "fr" | ANY_LANGUAGE) || !valid(&e.vector)
        })
    {
        return Err(DbError::Other("invalid semantic vectors".into()));
    }
    let model = index_key(model);
    cache_write(store, |tx| {
        let mut claim =
            tx.prepare("UPDATE semantic_sources SET model=? WHERE generation=? AND model IS NULL")?;
        let mut insert = tx.prepare(
            "INSERT INTO semantic_vectors(source,block,digest,language,vector) VALUES(?,?,?,?,?)",
        )?;
        let mut values = vectors.iter();
        for source in sources {
            let current = claim.execute(params![model, source.generation])? == 1;
            for (ordinal, (_, text)) in source.passages.iter().enumerate() {
                let Some(Some(e)) = values.next() else {
                    continue;
                };
                if !current {
                    continue;
                }
                let blob: Vec<_> = e.vector.iter().flat_map(|x| x.to_le_bytes()).collect();
                insert.execute(params![
                    source.generation,
                    ordinal as i64,
                    &Sha256::digest(text)[..],
                    stored_language(&e.language),
                    blob
                ])?;
            }
        }
        Ok(())
    })
}

/// The old similarity helper embeds every excerpt in the source language.
/// On a mixed-language shortlist, miss or corrupt row let it do so again.
pub fn scores(store: &Store, model: &str, texts: &[String]) -> DbResult<Option<Vec<f64>>> {
    store.with(|db| {
        let mut stmt = db.prepare(
            "SELECT v.language,v.vector FROM semantic_vectors v
            JOIN semantic_sources s ON s.generation=v.source
            WHERE v.digest=? AND s.model=? LIMIT 1",
        )?;
        let mut vectors = Vec::new();
        for text in texts {
            let Some((lang, bytes)) = stmt
                .query_row(params![&Sha256::digest(text)[..], index_key(model)], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
                })
                .optional()?
            else {
                return Ok(None);
            };
            if bytes.len() % 4 != 0 || bytes.len() > 4096 * 4 {
                return Ok(None);
            }
            let vector: Vec<_> = bytes
                .chunks_exact(4)
                .map(|x| f32::from_le_bytes(x.try_into().unwrap()))
                .collect();
            if !valid(&vector) {
                return Ok(None);
            }
            vectors.push((lang, vector));
        }
        let Some(((language, source), others)) = vectors.split_first() else {
            return Ok(None);
        };
        Ok(others
            .iter()
            .map(|(lang, v)| {
                ((lang == language || cutoff::multilingual(model)) && v.len() == source.len()).then(
                    || {
                        source
                            .iter()
                            .zip(v)
                            .map(|(a, b)| f64::from(*a) * f64::from(*b))
                            .sum()
                    },
                )
            })
            .collect())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrations, transfer};
    use serde_json::json;

    fn library() -> Store {
        let store = Store::open(&":memory:".into(), Default::default()).unwrap();
        execute(&store, "INSERT INTO notes(id,title,doc_json,created_at,updated_at)
            VALUES('n','Lecture','{\"type\":\"doc\",\"content\":[]}', '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')");
        store
    }

    fn execute(store: &Store, sql: &str) {
        store.with(|db| Ok(db.execute_batch(sql)?)).unwrap();
    }

    fn english(x: f32, y: f32) -> Option<Embedding> {
        Some(Embedding {
            language: "en".into(),
            vector: vec![x, y],
        })
    }

    fn matches(store: &Store, x: f32, y: f32) -> Vec<crate::db::model::NoteSummary> {
        crate::db::notes::query_hybrid(store, "discussion", 8, |_| {
            Some(("a", english(x, y).unwrap()))
        })
        .unwrap()
    }

    fn any(x: f32, y: f32) -> Option<Embedding> {
        Some(Embedding {
            language: ANY_LANGUAGE.into(),
            vector: vec![x, y],
        })
    }

    #[test]
    fn a_multilingual_match_has_to_stand_above_the_library() {
        let store = library();
        for id in 0..9 {
            execute(&store, &format!("INSERT INTO notes(id,title,doc_json,created_at,updated_at)
                VALUES('m{id}','Note {id}','{{\"type\":\"doc\",\"content\":[]}}','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')"));
        }
        let read = |best: f32| {
            execute(
                &store,
                "UPDATE semantic_sources SET model=NULL; DELETE FROM semantic_vectors",
            );
            let batch = pending(&store).unwrap();
            let vectors: Vec<_> = batch
                .iter()
                .map(|source| {
                    let score: f32 = if source.passages[0].1 == "Lecture" {
                        best
                    } else {
                        0.8
                    };
                    any(score, (1. - score * score).sqrt())
                })
                .collect();
            publish(&store, E5, &batch, &vectors).unwrap();
            let question = |_: &_| Some((E5, any(1., 0.).unwrap()));
            crate::db::notes::query_hybrid(&store, "discussion", 8, question).unwrap()
        };
        assert!(read(0.85).is_empty());
        let found = read(0.87);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "n");
        assert_eq!(progress(&store, Some(E5)).unwrap(), (10, 10));
        assert_eq!(progress(&store, Some(MISTRAL)).unwrap(), (0, 10));
        assert_eq!(progress(&store, None).unwrap(), (0, 10));
    }

    /// Notes of two languages, each scoring as given against the question.
    fn two_languages(store: &Store, model: &str, notes: &[(&str, f32)]) {
        execute(store, "DELETE FROM notes");
        for at in 0..notes.len() {
            execute(store, &format!("INSERT INTO notes(id,title,doc_json,created_at,updated_at)
                VALUES('m{at}','{at}','{{\"type\":\"doc\",\"content\":[]}}','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')"));
        }
        let batch = pending(store).unwrap();
        let vectors: Vec<_> = batch
            .iter()
            .map(|source| {
                let (language, score) = notes[source.passages[0].1.parse::<usize>().unwrap()];
                Some(Embedding {
                    language: language.into(),
                    vector: vec![score, (1. - score * score).sqrt()],
                })
            })
            .collect();
        publish(store, model, &batch, &vectors).unwrap();
    }

    fn asked_in(store: &Store, model: &str, language: &str) -> Vec<String> {
        let question = |_: &_| {
            let mut asked = any(1., 0.).unwrap();
            asked.language = language.into();
            Some((model, asked))
        };
        let rows = crate::db::notes::query_hybrid(store, "discussion", 8, question).unwrap();
        rows.into_iter().map(|row| row.id).collect()
    }

    #[test]
    fn a_question_is_measured_against_the_notes_of_its_own_language() {
        let store = library();
        let mut notes = vec![("en", 0.6); 9];
        notes.extend([("fr", 0.72); 9]);
        notes[3].1 = 0.67;
        two_languages(&store, MISTRAL, &notes);
        // Every French note scores higher than the English one that fits, and
        // none stands above the others.
        assert!(asked_in(&store, MISTRAL, "fr").is_empty());
        assert!(asked_in(&store, MISTRAL, ANY_LANGUAGE).is_empty());
        notes[12].1 = 0.79;
        two_languages(&store, MISTRAL, &notes);
        assert_eq!(asked_in(&store, MISTRAL, "fr"), ["m12"]);
        // Too few English notes to know what is usual: the bar is higher.
        two_languages(&store, MISTRAL, &notes[5..]);
        assert!(asked_in(&store, MISTRAL, "en").is_empty());

        // Apple's model compares a question with its own language only, and
        // asks for more as the library grows.
        let apple = "apple-contextual/test";
        let mut notes = vec![("en", 0.1); 9];
        notes.extend([("fr", 0.5); 9]);
        notes[3].1 = 0.31;
        two_languages(&store, apple, &notes);
        assert_eq!(asked_in(&store, apple, "en"), ["m3"]);
        assert!(asked_in(&store, apple, "fr").is_empty());
        notes.extend([("en", 0.1); 31]);
        two_languages(&store, apple, &notes);
        assert!(asked_in(&store, apple, "en").is_empty());
    }

    #[test]
    fn a_note_is_close_only_when_it_stands_out_from_the_others() {
        let store = library();
        let mut notes = vec![("en", 0.3); 14];
        for (at, note) in notes.iter_mut().enumerate() {
            note.1 += 0.01 * (at % 3) as f32;
        }
        notes[0].1 = 1.;
        two_languages(&store, MISTRAL, &notes);
        assert!(close_to(&store, MISTRAL, "m0").unwrap().is_empty());
        notes[5].1 = 0.8;
        two_languages(&store, MISTRAL, &notes);
        let close = close_to(&store, MISTRAL, "m0").unwrap();
        assert_eq!(close.len(), 1);
        assert_eq!((close[0].note_id.as_str(), close[0].close), ("m5", true));
        assert!(close[0].terms.is_empty());
        // Put away, it is not suggested.
        execute(&store, "UPDATE notes SET archived=1 WHERE id='m5'");
        assert!(close_to(&store, MISTRAL, "m0").unwrap().is_empty());
        two_languages(&store, MISTRAL, &notes[..8]);
        assert!(close_to(&store, MISTRAL, "m0").unwrap().is_empty());
    }

    #[test]
    fn what_cannot_be_used_is_counted() {
        let store = library();
        let batch = pending(&store).unwrap();
        assert_eq!(unusable(&store, Some("a")).unwrap(), 0);
        publish(&store, "a", &batch, &[None]).unwrap();
        assert_eq!(progress(&store, Some("a")).unwrap(), (1, 1));
        assert_eq!(unusable(&store, Some("a")).unwrap(), 1);
        assert_eq!(unusable(&store, None).unwrap(), 0);
    }

    #[test]
    fn the_trash_is_not_read_until_it_is_restored() {
        let store = library();
        execute(&store, "UPDATE notes SET trashed_at='2026-01-02T00:00:00Z'");
        assert!(pending(&store).unwrap().is_empty());
        assert_eq!(progress(&store, None).unwrap(), (0, 0));
        execute(&store, "UPDATE notes SET trashed_at=NULL");
        assert_eq!(pending(&store).unwrap().len(), 1);
    }

    #[test]
    fn v12_backfills_sources_and_rejects_stale_results_even_after_restore() {
        let store = library();
        execute(&store,"DROP TRIGGER semantic_note_added; DROP TRIGGER semantic_note_changed;
            DROP TRIGGER semantic_page_added; DROP TABLE semantic_vectors; DROP TABLE semantic_sources;
            PRAGMA user_version=12;");
        migrations::run(&store).unwrap();
        let old = pending(&store).unwrap();
        assert_eq!(old[0].passages, [(0, "Lecture".into())]);
        execute(&store, "UPDATE notes SET title='New'");
        publish(&store, "a", &old, &[english(1., 0.)]).unwrap();
        let new = pending(&store).unwrap();
        assert_eq!(new[0].passages, [(0, "New".into())]);
        let (backup, revision) = transfer::export_versioned(&store, "test").unwrap();
        publish(&store, "a", &new, &[english(1., 0.)]).unwrap();
        assert!(pending(&store).unwrap().is_empty());
        assert_eq!(
            transfer::export_versioned(&store, "test").unwrap().1,
            revision
        );
        assert_eq!(matches(&store, 1., 0.).len(), 1);
        let serialized = serde_json::to_string(&backup).unwrap();
        assert!(!serialized.contains("semantic"));
        transfer::import_checked(&store, &backup, "replace", Some(revision), || Ok(())).unwrap();
        publish(&store, "a", &new, &[english(1., 0.)]).unwrap();
        assert_eq!(pending(&store).unwrap().len(), 1);
        assert!(scores(&store, "a", &["New".into()]).unwrap().is_none());
        assert!(matches(&store, 1., 0.).is_empty());
        let (_, base) = transfer::export_versioned(&store, "test").unwrap();
        execute(&store, "UPDATE notes SET title='Student'");
        assert!(
            transfer::import_checked(&store, &backup, "replace", Some(base), || Ok(())).is_err()
        );
    }

    #[test]
    fn model_and_language_boundaries_and_transcript_sections() {
        let store = library();
        let doc = json!({"type":"doc","content":[
            {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"Transcript"}]},
            {"type":"paragraph","content":[{"type":"text","text":"5:00 · English"}]},
            {"type":"paragraph","attrs":{"audioAnchor":{"recordingId":"rec","offsetMs":1200}},
              "content":[{"type":"text","text":"Spoken words"}]}
        ]});
        store
            .with(|db| Ok(db.execute("UPDATE notes SET doc_json=?", [doc.to_string()])?))
            .unwrap();
        let batch = pending(&store).unwrap();
        assert_eq!(
            batch[0].passages,
            [(0, "Lecture".into()), (3, "Spoken words".into())]
        );
        let texts = ["Lecture".to_string(), "Spoken words".to_string()];
        assert!(publish(
            &store,
            "a",
            &batch,
            &[english(1., 0.), english(f32::NAN, 0.)]
        )
        .is_err());
        assert!(publish(&store, "a", &batch, &[]).is_err());
        publish(&store, "a", &batch, &[english(1., 0.), english(0., 1.)]).unwrap();
        let hits = matches(&store, 0., 1.);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].semantic_block, Some(3));
        assert_eq!(hits[0].snippet, "Spoken words");
        execute(&store, "UPDATE notes SET pinned=1");
        assert_eq!(scores(&store, "a", &texts).unwrap(), Some(vec![0.]));
        assert!(scores(&store, "b", &texts).unwrap().is_none());
        prepare(&store, "b").unwrap();
        assert_eq!(pending(&store).unwrap().len(), 1);
        publish(
            &store,
            "b",
            &batch,
            &[
                english(1., 0.),
                Some(Embedding {
                    language: "fr".into(),
                    vector: vec![0., 1.],
                }),
            ],
        )
        .unwrap();
        assert!(scores(&store, "b", &texts).unwrap().is_none());
        execute(&store, "DELETE FROM notes");
        assert!(scores(&store, "b", &texts[..1]).unwrap().is_none());
    }

    #[test]
    fn later_note_passages_return_the_matching_snippet_and_no_audio_anchor() {
        let store = library();
        let body = format!("{} concluding evidence", "a".repeat(792));
        let doc = json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":body}]}
        ]});
        store
            .with(|db| Ok(db.execute("UPDATE notes SET doc_json=?", [doc.to_string()])?))
            .unwrap();
        let batch = pending(&store).unwrap();
        publish(&store, "a", &batch, &[english(0., 1.), english(1., 0.)]).unwrap();
        let hits = matches(&store, 1., 0.);
        assert_eq!(hits[0].semantic_block, Some(0));
        assert_eq!(hits[0].snippet, "concluding evidence");
        execute(&store, "UPDATE semantic_sources SET model='a'");
        prepare(&store, "a").unwrap();
        assert_eq!(pending(&store).unwrap().len(), 1);
    }

    #[test]
    fn replacing_a_pdf_retires_its_vectors_and_read_only_refuses_publication() {
        let store = library();
        execute(&store,"INSERT INTO assets(id,mime,bytes,created_at) VALUES('a','application/pdf',1,'now'),('b','application/pdf',1,'now');
            INSERT INTO attachments(id,note_id,asset_id,name,created_at) VALUES('deck','n','a','Slides','now');
            INSERT INTO pdf_indexed VALUES('deck');
            INSERT INTO pdf_pages(id,attachment_id,page) VALUES(7,'deck',3);
            INSERT INTO pdf_fts(rowid,body) VALUES(7,printf('%0800d',1) || ' Slide text');");
        let batch = pending(&store).unwrap();
        assert_eq!(batch[0].passages[1], (0, "Slide text".into()));
        publish(&store, "a", &batch, &[None, english(1., 0.), None]).unwrap();
        let texts = ["Slide text".into(), "Slide text".into()];
        assert_eq!(scores(&store, "a", &texts).unwrap(), Some(vec![1.]));
        let hits = matches(&store, 1., 0.);
        assert_eq!(hits[0].pdf_hit.as_ref().unwrap().page, 3);
        assert_eq!(hits[0].snippet, "Slide text");
        execute(&store, "UPDATE attachments SET asset_id='b'");
        assert!(matches(&store, 1., 0.).is_empty());
        assert!(scores(&store, "a", &texts).unwrap().is_none());
        store.make_read_only().unwrap();
        assert!(matches!(
            publish(&store, "a", &[], &[]),
            Err(DbError::ReadOnly)
        ));
    }
}
