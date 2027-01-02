//! Fetching multilingual-e5-small, and only on the student's click. NotaBene
//! ships no model: these two files come from a pinned revision and are used
//! only if they are byte for byte the ones recorded here.
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

const SOURCE: &str = "https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3";

pub(super) struct File {
    pub name: &'static str,
    path: &'static str,
    size: u64,
    sha256: &'static str,
}

pub(super) const MODEL: File = File {
    name: "model.onnx",
    path: "onnx/model_qint8_avx512_vnni.onnx",
    size: 118_346_824,
    sha256: "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88",
};
pub(super) const TOKENIZER: File = File {
    name: "tokenizer.json",
    path: "tokenizer.json",
    size: 17_082_730,
    sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
};
const FILES: [&File; 2] = [&TOKENIZER, &MODEL];
pub(super) const SIZE: u64 = MODEL.size + TOKENIZER.size;

#[derive(Default)]
struct State {
    running: Option<CancellationToken>,
    done: u64,
    failure: Option<&'static str>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn with_state<T>(work: impl FnOnce(&mut State) -> T) -> T {
    let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
    work(state.get_or_insert_default())
}

pub(super) fn folder(data: &Path) -> PathBuf {
    data.join("models/multilingual-e5-small/614241f6")
}

/// Sizes only. The content was checked before the files got their names.
pub(super) fn installed(dir: &Path) -> bool {
    FILES.iter().all(|file| {
        std::fs::metadata(dir.join(file.name)).is_ok_and(|found| found.len() == file.size)
    })
}

/// Whether it is running, how far it is, and why the last one failed.
pub(super) fn progress() -> (bool, u64, Option<&'static str>) {
    with_state(|state| (state.running.is_some(), state.done, state.failure))
}

pub(super) fn cancel() {
    with_state(|state| {
        if let Some(token) = &state.running {
            token.cancel();
        }
    });
}

pub(super) async fn install(dir: &Path) -> Result<(), String> {
    let token = CancellationToken::new();
    let started = with_state(|state| {
        if state.running.is_some() {
            return false;
        }
        *state = State {
            running: Some(token.clone()),
            ..Default::default()
        };
        true
    });
    if !started {
        return Err("busy".into());
    }
    let result = tokio::select! {
        () = token.cancelled() => Err("cancelled"),
        result = fetch_all(dir) => result,
    };
    if result.is_err() {
        // A half-made folder is of no use to anyone, and it is large.
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
    with_state(|state| {
        state.running = None;
        state.failure = result.err().filter(|code| *code != "cancelled");
    });
    result.map_err(str::to_owned)
}

async fn fetch_all(dir: &Path) -> Result<(), &'static str> {
    tokio::fs::create_dir_all(dir).await.map_err(|_| "disk")?;
    if fs2::available_space(dir).map_err(|_| "disk")? < SIZE * 2 {
        return Err("no_space");
    }
    let client = crate::ai::client(true).map_err(|_| "network")?;
    for file in FILES {
        let response = client
            .get(format!("{SOURCE}/{}", file.path))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| "network")?;
        let partial = dir.join(format!("{}.partial", file.name));
        let mut output = tokio::fs::File::create(&partial)
            .await
            .map_err(|_| "disk")?;
        let mut body = response.bytes_stream();
        let mut hasher = Sha256::new();
        let mut length = 0;
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|_| "network")?;
            length += chunk.len() as u64;
            if length > file.size {
                return Err("verification");
            }
            hasher.update(&chunk);
            output.write_all(&chunk).await.map_err(|_| "disk")?;
            with_state(|state| state.done += chunk.len() as u64);
        }
        output.sync_all().await.map_err(|_| "disk")?;
        drop(output);
        if length != file.size || format!("{:x}", hasher.finalize()) != file.sha256 {
            return Err("verification");
        }
        tokio::fs::rename(&partial, dir.join(file.name))
            .await
            .map_err(|_| "disk")?;
    }
    Ok(())
}

pub(super) fn remove(dir: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(dir) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err("disk".into()),
        _ => Ok(()),
    }
}

#[tokio::test]
#[ignore = "downloads 135 MB from Hugging Face"]
async fn downloads_the_pinned_files_and_removes_them() {
    let dir = tempfile::tempdir().unwrap();
    let dir = folder(dir.path());
    let stopped = async {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        assert!(progress().0);
        cancel();
    };
    let (result, ()) = tokio::join!(install(&dir), stopped);
    assert_eq!(result, Err("cancelled".into()));
    assert!(!dir.exists() && progress().2.is_none());

    install(&dir).await.unwrap();
    assert!(installed(&dir));
    assert_eq!(progress(), (false, SIZE, None));
    super::e5::Reader::open(&dir).unwrap();
    remove(&dir).unwrap();
    assert!(!installed(&dir));
    remove(&dir).unwrap();
}
