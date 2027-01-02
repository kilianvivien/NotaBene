//! One sequential pipe to a helper that stays open. Questions have a helper of
//! their own, so a search never queues behind a transcript. Killing the child unblocks
//! the I/O thread even if it is stuck writing a request.
use super::Batch;
use serde::Serialize;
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
    fn start(mut command: Command) -> Result<Self, String> {
        let child = command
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

    fn request<T: Serialize>(&self, texts: &[T], patience: Duration) -> Result<Batch, String> {
        let mut bytes = serde_json::to_vec(texts).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        self.send
            .send(bytes)
            .map_err(|_| "embedding worker stopped")?;
        let batch = self
            .receive
            .recv_timeout(patience)
            .map_err(|_| "embedding worker unavailable")?;
        if batch.vectors.len() != texts.len() || batch.model.len() > 128 {
            return Err("invalid embedding batch".into());
        }
        Ok(batch)
    }
}

/// A helper that is started when it is first asked something.
pub(super) struct Indexer {
    worker: Option<Worker>,
    command: fn() -> Result<Command, String>,
    patience: Duration,
}

impl Indexer {
    pub(super) const fn new(command: fn() -> Result<Command, String>, patience: Duration) -> Self {
        Self {
            worker: None,
            command,
            patience,
        }
    }

    /// End the process, which gives back the memory its models take.
    pub(super) fn release(&mut self) {
        self.worker = None;
    }

    pub(super) fn is_open(&self) -> bool {
        self.worker.is_some()
    }

    pub(super) fn embed<T: Serialize>(&mut self, texts: &[T]) -> Result<Batch, String> {
        if self.worker.is_none() {
            self.worker = Some(Worker::start((self.command)()?)?);
        }
        let worker = self.worker.as_ref().unwrap();
        let result = worker.request(texts, self.patience);
        if result.is_err() {
            self.worker = None;
        }
        result
    }
}

#[test]
#[cfg(target_os = "macos")]
fn reuses_the_helper_and_discards_a_broken_pipe() {
    let mut indexer = super::apple_indexer();
    let first = indexer.embed::<&str>(&[]).unwrap();
    let worker = indexer.worker.as_ref().unwrap().child.id();
    let second = indexer
        .embed(&[super::Passage::of(
            "A brief study of the history of language.",
        )])
        .unwrap();
    assert_eq!(first.model, second.model);
    assert_eq!(second.vectors.len(), 1);
    let child = &mut indexer.worker.as_mut().unwrap().child;
    assert_eq!(worker, child.id());
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(indexer.embed::<&str>(&[]).is_err());
    assert!(indexer.worker.is_none());
    assert_eq!(indexer.embed::<&str>(&[]).unwrap().model, first.model);
}
