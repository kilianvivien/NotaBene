//! One sequential pipe for background batches. Queries have a helper of their own (`query.rs`)
//! so a search never queues behind a transcript. Killing the child unblocks
//! the I/O thread even if it is stuck writing a request.
use super::Batch;
use crate::asr::apple::helper_path;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

struct Worker {
    child: Child,
    send: mpsc::Sender<Vec<u8>>,
    receive: mpsc::Receiver<Batch>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Worker {
    fn start() -> Result<Self, String> {
        let child = Command::new(helper_path()?)
            .arg("embedding-worker")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let (send, requests) = mpsc::channel::<Vec<u8>>();
        let (responses, receive) = mpsc::channel();
        let mut worker = Self {
            child,
            send,
            receive,
        };
        let mut input = worker.child.stdin.take().ok_or("missing worker input")?;
        let mut output = BufReader::new(worker.child.stdout.take().ok_or("missing worker output")?);
        std::thread::Builder::new()
            .name("embedding-pipe".into())
            .spawn(move || {
                for request in requests {
                    if input.write_all(&request).is_err() {
                        break;
                    }
                    let mut line = Vec::new();
                    if output
                        .by_ref()
                        .take(4 * 1024 * 1024)
                        .read_until(b'\n', &mut line)
                        .is_err()
                        || !line.ends_with(b"\n")
                    {
                        break;
                    }
                    let Ok(batch) = serde_json::from_slice(&line) else {
                        break;
                    };
                    if responses.send(batch).is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(worker)
    }

    fn request(&self, texts: &[&str]) -> Result<Batch, String> {
        let mut bytes = serde_json::to_vec(texts).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        self.send
            .send(bytes)
            .map_err(|_| "embedding worker stopped")?;
        let batch = self
            .receive
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "embedding worker unavailable")?;
        if batch.vectors.len() != texts.len() || batch.model.len() > 128 {
            return Err("invalid embedding batch".into());
        }
        Ok(batch)
    }
}

#[derive(Default)]
pub(super) struct Indexer(Option<Worker>);

impl Indexer {
    pub(super) fn embed(&mut self, texts: &[&str]) -> Result<Batch, String> {
        if self.0.is_none() {
            self.0 = Some(Worker::start()?);
        }
        let result = self.0.as_ref().unwrap().request(texts);
        if result.is_err() {
            self.0 = None;
        }
        result
    }
}

#[test]
#[cfg(target_os = "macos")]
fn reuses_the_helper_and_discards_a_broken_pipe() {
    let mut indexer = Indexer::default();
    let first = indexer.embed(&[]).unwrap();
    let worker = indexer.0.as_ref().unwrap().child.id();
    let second = indexer
        .embed(&["A brief study of the history of language."])
        .unwrap();
    assert_eq!(first.model, second.model);
    assert_eq!(second.vectors.len(), 1);
    let child = &mut indexer.0.as_mut().unwrap().child;
    assert_eq!(worker, child.id());
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(indexer.embed(&[]).is_err());
    assert!(indexer.0.is_none());
    assert_eq!(indexer.embed(&[]).unwrap().model, first.model);
}
