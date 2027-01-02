//! Mistral Embed, with the student's own key and only when they chose it. The
//! text of the library leaves the Mac here, so the address is fixed in the
//! program and never read from a setting.
use notabene_store::db::semantic::{Embedding, ANY_LANGUAGE};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use tauri::AppHandle;

/// Mistral's name for it. `MISTRAL` is the name our vectors are kept under.
const MODEL: &str = "mistral-embed";
const ADDRESS: &str = "https://api.mistral.ai/v1/embeddings";
/// The account the key of the app's Mistral provider is stored under
/// (`secretKeyFor` in `src/lib/ai/providers.ts`).
const KEY: &str = "ai.mistral.apiKey";
const MAX_ANSWER: usize = 8 * 1024 * 1024;
const DIMENSIONS: usize = 1024;

#[derive(Deserialize)]
struct Answer {
    data: Vec<Row>,
}

#[derive(Deserialize)]
struct Row {
    index: usize,
    embedding: Vec<f32>,
}

pub(super) fn key(app: &AppHandle) -> Result<String, &'static str> {
    crate::settings::secrets_get(app.clone(), KEY.into())
        .ok()
        .flatten()
        .filter(|key| !key.trim().is_empty())
        .ok_or("no_key")
}

/// For the index, which has time: a busy server is asked again, twice.
pub(super) fn passages(key: &str, texts: &[&str]) -> Result<Vec<Option<Embedding>>, &'static str> {
    let mut wait = [3, 15].into_iter();
    loop {
        match ask(key, texts, Duration::from_secs(60)) {
            Err("busy") => match wait.next() {
                Some(seconds) => std::thread::sleep(Duration::from_secs(seconds)),
                None => return Err("busy"),
            },
            result => return result,
        }
    }
}

/// For someone waiting for results: once, and not for long.
pub(super) fn question(key: &str, text: &str) -> Result<Option<Embedding>, &'static str> {
    Ok(ask(key, &[text], Duration::from_secs(5))?.pop().flatten())
}

/// Called from plain threads and from inside a runtime alike, so the request
/// gets a thread of its own to wait on.
fn ask(
    key: &str,
    texts: &[&str],
    patience: Duration,
) -> Result<Vec<Option<Embedding>>, &'static str> {
    std::thread::scope(|scope| {
        scope
            .spawn(|| tauri::async_runtime::block_on(request(key, texts, patience)))
            .join()
            .unwrap_or(Err("stopped"))
    })
}

async fn request(
    key: &str,
    texts: &[&str],
    patience: Duration,
) -> Result<Vec<Option<Embedding>>, &'static str> {
    let mut response = crate::ai::client(false)
        .map_err(|_| "stopped")?
        .post(ADDRESS)
        .timeout(patience)
        .bearer_auth(key)
        .json(&json!({ "model": MODEL, "input": texts }))
        .send()
        .await
        .map_err(|_| "offline")?;
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("key_refused"),
        402 | 429 | 500..=599 => return Err("busy"),
        _ => return Err("stopped"),
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "offline")? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_ANSWER {
            return Err("stopped");
        }
    }
    read(&body, texts.len()).ok_or("stopped")
}

/// One vector for each text, in the order asked, or nothing at all.
fn read(body: &[u8], count: usize) -> Option<Vec<Option<Embedding>>> {
    let mut answer: Answer = serde_json::from_slice(body).ok()?;
    answer.data.sort_by_key(|row| row.index);
    if answer.data.len() != count {
        return None;
    }
    let rows = answer.data.into_iter().enumerate();
    rows.map(|(at, row)| {
        if row.index != at || row.embedding.len() != DIMENSIONS {
            return None;
        }
        Some(super::unit(row.embedding).map(|vector| Embedding {
            language: ANY_LANGUAGE.into(),
            vector,
        }))
    })
    .collect()
}

#[test]
fn an_answer_is_put_in_order_and_an_incomplete_one_is_refused() {
    let row = |index: usize, at: usize| {
        let mut values = vec![0.; DIMENSIONS];
        values[at] = 2.;
        json!({ "index": index, "embedding": values })
    };
    let body = |rows: serde_json::Value| serde_json::to_vec(&json!({ "data": rows })).unwrap();
    let read_back = read(&body(json!([row(1, 7), row(0, 3)])), 2).unwrap();
    let first = read_back[0].as_ref().unwrap();
    assert_eq!((first.vector[3], first.language.as_str()), (1., "mul"));
    assert_eq!(read_back[1].as_ref().unwrap().vector[7], 1.);
    assert!(read(&body(json!([row(0, 3)])), 2).is_none());
    assert!(read(&body(json!([row(0, 3), row(0, 4)])), 2).is_none());
    assert!(read(&body(json!([{ "index": 0, "embedding": [1.0] }])), 1).is_none());
    assert!(read(b"<html>", 1).is_none());
}
