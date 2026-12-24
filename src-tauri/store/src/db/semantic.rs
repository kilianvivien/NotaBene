//! Rebuildable on-device sentence index. The queue lives in the same
//! transaction as the source, but extraction and inference hold no DB lock.
mod neighbours;
mod search;
use super::{DbError, DbResult, Store};
pub use neighbours::neighbours;
use rusqlite::{params, OptionalExtension};
pub use search::{query_text, search};
pub(super) use search::{search_in, with_reader};
use sha2::{Digest, Sha256};
use std::sync::atomic::Ordering;

pub struct Source {
    generation: i64,
    pub passages: Vec<(usize, String)>,
}

#[derive(Clone, serde::Deserialize)]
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

/// Live notes the current model has yet to read. Until it reaches zero, a
/// search by meaning answers from part of the library.
pub fn unread(store: &Store) -> DbResult<u32> {
    store.with(|db| {
        Ok(db.query_row(
            "SELECT count(*) FROM semantic_sources s JOIN notes n ON n.id=s.note_id
            WHERE s.model IS NULL AND n.trashed_at IS NULL",
            [],
            |row| row.get(0),
        )?)
    })
}

pub fn pending(store: &Store) -> DbResult<Vec<Source>> {
    store.ensure_writable()?;
    let rows = store.with(|db| {
        let mut stmt = db.prepare(
            "SELECT s.generation, n.title, n.doc_json,
            (SELECT substr(body,1,12800) FROM pdf_fts WHERE rowid=s.page_id)
            FROM semantic_sources s LEFT JOIN notes n ON n.id=s.note_id
            WHERE s.model IS NULL ORDER BY s.generation DESC LIMIT 32",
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
        batch.push(Source {
            generation,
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
        || vectors
            .iter()
            .flatten()
            .any(|e| !matches!(e.language.as_str(), "en" | "fr") || !valid(&e.vector))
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
                    e.language,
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
                (lang == language && v.len() == source.len()).then(|| {
                    source
                        .iter()
                        .zip(v)
                        .map(|(a, b)| f64::from(*a) * f64::from(*b))
                        .sum()
                })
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
