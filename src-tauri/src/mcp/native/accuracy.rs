//! The accuracy sets of 2.1 (plan §2.1 step 1) against this Mac's sentence
//! models: search by meaning, the unrelated controls, and Related notes.
//! Never print a held case, only totals. From `src-tauri`:
//! `NB_ACCURACY_HITS=../src/lib/eval/meaning-hits.json cargo test --lib
//! accuracy_baseline -- --ignored --nocapture`
//! `NB_SEARCH_MODEL=e5 NB_E5_DIR=<folder>` or `NB_SEARCH_MODEL=mistral` (with
//! `MISTRAL_API_KEY`, paid) measures another model. Write no hits file then.
use super::tests::{course, note, paragraph, store};
use super::*;
use std::collections::BTreeMap;
use std::time::Instant;

fn strings(value: &Value) -> Vec<&str> {
    let list = value.as_array().unwrap();
    list.iter().map(|v| v.as_str().unwrap()).collect()
}

#[tokio::test]
#[ignore = "requires installed macOS sentence models"]
async fn accuracy_baseline() {
    use notabene_store::db::semantic;
    let sets: Value =
        serde_json::from_str(include_str!("../../../../src/lib/eval/accuracy.json")).unwrap();
    let list = |key: &str| sets[key].as_array().unwrap();
    let (_dir, store) = store();
    let mut courses: Vec<_> = list("notes")
        .iter()
        .map(|n| n["courseId"].as_str().unwrap())
        .collect();
    courses.sort_unstable();
    courses.dedup();
    for id in courses {
        course(&store, id);
    }
    let rows: Vec<_> = list("notes")
        .iter()
        .map(|entry| {
            let content: Vec<_> = strings(&entry["paragraphs"])
                .into_iter()
                .map(|text| paragraph(text)["content"][0].clone())
                .collect();
            note(
                json!({"id":entry["id"],"title":entry["title"],"courseId":entry["courseId"],
                "doc":{"type":"doc","content":content}}),
            )
        })
        .collect();
    notes::upsert_many(&store, &rows).unwrap();
    let (passages, indexed) = crate::semantic::index_fixture(&store);
    eprintln!("{passages} passages, {indexed} with a vector");

    // What the model itself can tell apart, before the cut-offs. Tuning can
    // not do better than this.
    let texts: Vec<String> = list("notes")
        .iter()
        .map(|n| {
            format!(
                "{}\n{}",
                n["title"].as_str().unwrap(),
                strings(&n["paragraphs"]).join("\n")
            )
        })
        .collect();
    let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
    let mut vectors = Vec::new();
    for (entries, texts) in list("notes").chunks(20).zip(texts.chunks(20)) {
        let read = crate::semantic::embed_fixture(texts);
        for (entry, read) in entries.iter().zip(read) {
            let read = read.expect("a language the models know");
            vectors.push((entry["id"].as_str().unwrap(), read.language, read.vector));
        }
    }
    for lang in ["en", "fr"] {
        let (mut asked, mut unread, mut first, mut three) = (0, 0, 0, 0);
        let (mut right, mut control) = (Vec::new(), Vec::new());
        let mine = |q: &&Value| q["half"] == "development" && q["lang"] == lang;
        let all = list("questions").iter().chain(list("controls"));
        for entry in all.filter(mine) {
            let query = json!({"scope":"live","text":entry["question"]});
            let query = serde_json::from_value(query).unwrap();
            let wanted = entry["relevantNoteIds"][0].as_str();
            asked += usize::from(wanted.is_some());
            let Some((_, asks)) = crate::semantic::query_vector(&query) else {
                unread += 1;
                continue;
            };
            let mut best = BTreeMap::<&str, f32>::new();
            for (id, language, vector) in &vectors {
                if *language == asks.language {
                    let score = asks.vector.iter().zip(vector).map(|(x, y)| x * y).sum();
                    let held = best.entry(id).or_insert(score);
                    *held = held.max(score);
                }
            }
            let mut ranked: Vec<_> = best.into_iter().collect();
            ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
            match wanted {
                None => control.extend(ranked.first().map(|r| r.1)),
                Some(wanted) => {
                    let place = ranked.iter().position(|r| r.0 == wanted);
                    first += usize::from(place == Some(0));
                    three += usize::from(place.is_some_and(|at| at < 3));
                    right.extend(place.map(|at| ranked[at].1));
                }
            }
        }
        let of_notes = vectors.iter().filter(|v| v.0.starts_with(lang));
        let (own, other): (Vec<_>, Vec<_>) = of_notes.partition(|v| v.1 == lang);
        right.sort_by(f32::total_cmp);
        control.sort_by(f32::total_cmp);
        eprintln!(
            "development {lang}, no cut-off: first {first}/{asked}, in three {three}/{asked}, \
             {unread} not read; right note scores {right:.2?}; controls {control:.2?}; \
             notes read as {lang} {}, as the other {}",
            own.len(),
            other.len()
        );
    }

    let mut hits = BTreeMap::new();
    let mut times = Vec::new();
    for half in ["development", "held"] {
        for lang in ["en", "fr"] {
            let mine = |entry: &&Value| entry["half"] == half && entry["lang"] == lang;
            for kind in ["meaning", "words"] {
                let (mut asked, mut text, mut both, mut first, mut extra) = (0, 0, 0, 0, 0);
                let of_kind = |q: &&Value| mine(q) && q["kind"] == kind;
                for entry in list("questions").iter().filter(of_kind) {
                    let query = entry["question"].as_str().unwrap();
                    let wanted = strings(&entry["relevantNoteIds"]);
                    let words = notes::query_text(&store, query, 8).unwrap();
                    let started = Instant::now();
                    let all = notes::query_hybrid(&store, query, 8, crate::semantic::query_vector)
                        .unwrap();
                    times.push(started.elapsed());
                    let right = |n: &crate::db::model::NoteSummary| wanted.contains(&&*n.id);
                    asked += 1;
                    text += usize::from(words.iter().any(right));
                    both += usize::from(all.iter().any(right));
                    first += usize::from(all.first().is_some_and(right));
                    extra += all.iter().filter(|n| !right(n)).count();
                    if half == "development" && !all.iter().any(right) {
                        eprintln!("  missed: {query}");
                    }
                }
                eprintln!(
                    "{half} {lang} {kind}: text {text}/{asked}, hybrid {both}/{asked}, \
                     first {first}, other rows {extra}"
                );
            }
            let (mut gained, mut asked) = (0, 0);
            for entry in list("controls").iter().filter(mine) {
                let query = entry["question"].as_str().unwrap();
                let all = notes::query_hybrid(&store, query, 8, crate::semantic::query_vector);
                let close = all.unwrap().iter().any(|n| n.semantic_block.is_some());
                asked += 1;
                gained += usize::from(close);
            }
            eprintln!("{half} {lang} controls with a meaning row: {gained}/{asked}");

            let (mut shown, mut right, mut wanted) = (0, 0, 0);
            for entry in list("notes").iter().filter(mine) {
                let read = crate::db::related::read(&store, entry["id"].as_str().unwrap())
                    .unwrap()
                    .unwrap();
                let scores = match read.related.len() {
                    0 | 1 => None,
                    _ => crate::commands::score_related(store.clone(), read.excerpts.clone())
                        .await
                        .ok(),
                };
                let labels = strings(&entry["related"]);
                if *half == *"development" {
                    let listed = read.related.iter().enumerate();
                    let listed = listed.map(|(at, row)| {
                        let score = scores.as_ref().and_then(|scores| scores.get(at));
                        (labels.contains(&&*row.note_id), score)
                    });
                    let listed: Vec<_> = listed.collect();
                    eprintln!("  by words, {} wanted: {listed:.2?}", labels.len());
                }
                let (_, rows) = read.finish(
                    scores.as_deref(),
                    crate::semantic::close_to(&store, entry["id"].as_str().unwrap()),
                );
                shown += rows.len();
                right += rows
                    .iter()
                    .filter(|r| labels.contains(&&*r.note_id))
                    .count();
                wanted += labels.len();
            }
            eprintln!("{half} {lang} related: {right} right, {shown} shown, {wanted} wanted");
        }
    }
    times.sort();
    eprintln!(
        "query, median {:?} of {}",
        times[times.len() / 2],
        times.len()
    );

    // What Ask asks the reader: the whole question, with no text rows first.
    // A follow-up also after the question before it, as `turnQuestion` puts it.
    let asked: Vec<String> = list("questions")
        .iter()
        .chain(list("followUps"))
        .flat_map(|entry| {
            let question = entry["question"].as_str().unwrap();
            let prior = entry["prior"].as_array().and_then(|p| p.last());
            let whole = prior.map(|p| format!("{} {question}", p.as_str().unwrap()));
            std::iter::once(question.to_owned()).chain(whole)
        })
        .collect();
    for text in &asked {
        let query = serde_json::from_value(json!({"scope":"live","text":text,"limit":8})).unwrap();
        // Ask searches the words itself, and takes only what is close.
        let mut rows =
            semantic::supplements(&store, &query, crate::semantic::query_vector).unwrap();
        rows.retain(|row| row.most_words.is_none());
        let rows: Vec<_> = rows
            .iter()
            .map(|n| json!({"id":n.id,"snippet":n.snippet}))
            .collect();
        hits.insert(text, rows);
    }
    if let Some(path) = std::env::var_os("NB_ACCURACY_HITS") {
        std::fs::write(path, serde_json::to_string_pretty(&hits).unwrap() + "\n").unwrap();
    }
}
