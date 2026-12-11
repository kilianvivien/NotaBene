//! Running one conversion in `notabene-docparse` and surviving whatever it
//! does.
//!
//! The parsers read untrusted binaries. In process, a panic was caught at the
//! `spawn_blocking` join, but a stack overflow or an abort took NotaBene down
//! with the student's unsaved typing. Here the worst a document can do is end
//! a child process, and that comes back as a named error.
//!
//! Every way out is bounded: the document going in (`Request::check`), the
//! answer coming back (`Limits::max_output`), the time it takes
//! (`Limits::timeout`), and stderr, which is drained so a chatty helper can
//! never block on a full pipe. Cancel and quit kill the child through its
//! [`Slot`]. There is no fallback to parsing in process -- the point of the
//! helper is that this process never runs a parser.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::protocol::{
    ImportedDocument, PageText, Request, Response, CONVERSION_TIMEOUT, MAX_OUTPUT_BYTES,
};

/// The helper died: a signal, an abort, a stack overflow, a non-zero exit, or
/// an answer that is not one. Translated in the webview (`import.parserCrashed`).
pub const E_CRASHED: &str = "parser_crashed";
/// The helper did not answer in time and was killed (`import.parserTimeout`).
pub const E_TIMEOUT: &str = "parser_timeout";
/// The helper could not be started -- missing from the build, most likely
/// (`import.parserUnavailable`).
pub const E_UNAVAILABLE: &str = "parser_unavailable";
/// Cancelled by the student; the dialog that asked is already gone.
pub const E_CANCELLED: &str = "cancelled";
/// Shared with the parsers' own resource limit (`import.tooLarge`).
pub const E_TOO_LARGE: &str = "too_large";

/// How much of the helper's stderr is kept for the log. The rest is read and
/// dropped: it exists only so a crash leaves a clue.
const STDERR_TAIL_BYTES: usize = 4096;
const POLL: Duration = Duration::from_millis(10);

/// The program to run. `args` is empty in the app; tests use it to run a
/// stand-in that crashes on cue.
#[derive(Debug, Clone)]
pub struct Helper {
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

impl Helper {
    pub fn new(program: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            args: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub timeout: Duration,
    pub max_output: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            timeout: CONVERSION_TIMEOUT,
            max_output: MAX_OUTPUT_BYTES,
        }
    }
}

enum State {
    Idle,
    Running(Child),
    Cancelled,
}

/// Where a running conversion's child lives, so another thread can kill it.
///
/// Cancelling before the child exists is remembered: the run then refuses to
/// start rather than racing a cancel that already happened.
#[derive(Clone)]
pub struct Slot(Arc<Mutex<State>>);

impl Default for Slot {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(State::Idle)))
    }
}

impl Slot {
    /// Kill the child, if there is one, and make the run report `cancelled`.
    pub fn cancel(&self) {
        let mut state = lock(&self.0);
        if let State::Running(mut child) = std::mem::replace(&mut *state, State::Cancelled) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub fn is_running(&self) -> bool {
        matches!(*lock(&self.0), State::Running(_))
    }
}

/// A poisoned lock here only means another thread panicked holding a child
/// handle; killing it is still the right thing to do.
fn lock(mutex: &Mutex<State>) -> std::sync::MutexGuard<'_, State> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn fail(code: &str, message: impl std::fmt::Display) -> String {
    format!("{code}:{message}")
}

/// Run one conversion. `body` is the document; `request.length()` must be its
/// length.
pub fn run(
    helper: &Helper,
    request: &Request,
    body: &[u8],
    limits: &Limits,
    slot: &Slot,
) -> Result<ImportedDocument, String> {
    match run_request(helper, request, body, limits, slot)? {
        Response::Ok(document) => Ok(document),
        _ => Err(fail(
            E_CRASHED,
            "the document reader answered another question",
        )),
    }
}

/// The text of some pages of a PDF (`Request::PdfPageText`).
pub fn run_pages(
    helper: &Helper,
    request: &Request,
    body: &[u8],
    limits: &Limits,
    slot: &Slot,
) -> Result<Vec<PageText>, String> {
    if !matches!(request, Request::PdfPageText { .. }) {
        return Err(fail("read_failed", "not a page text request"));
    }
    match run_request(helper, request, body, limits, slot)? {
        Response::Pages(pages) => Ok(pages),
        _ => Err(fail(
            E_CRASHED,
            "the document reader answered another question",
        )),
    }
}

/// Spawn the helper for one request and read its one answer, which is never
/// an `Err` here: that becomes the `Err` of the result.
fn run_request(
    helper: &Helper,
    request: &Request,
    body: &[u8],
    limits: &Limits,
    slot: &Slot,
) -> Result<Response, String> {
    request.check()?;
    if request.length() != body.len() as u64 {
        return Err(fail(
            "read_failed",
            "the document length does not match its header",
        ));
    }
    let mut header = serde_json::to_vec(request).map_err(|error| fail("read_failed", error))?;
    header.push(b'\n');

    let mut command = Command::new(&helper.program);
    command
        .args(&helper.args)
        // Nothing of the app's environment reaches a parser: no HOME, no
        // proxy settings, no key a future feature might put in a variable.
        .env_clear()
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut pipes = {
        let mut state = lock(&slot.0);
        if matches!(*state, State::Cancelled) {
            return Err(fail(E_CANCELLED, "the import was cancelled"));
        }
        let mut child = command.spawn().map_err(|error| {
            fail(
                E_UNAVAILABLE,
                format!("the document reader could not start: {error}"),
            )
        })?;
        let pipes = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        *state = State::Running(child);
        pipes
    };
    let (Some(mut stdin), Some(stdout), Some(stderr)) =
        (pipes.0.take(), pipes.1.take(), pipes.2.take())
    else {
        slot.cancel();
        return Err(fail(E_UNAVAILABLE, "the document reader has no pipes"));
    };

    let oversized = AtomicBool::new(false);
    let started = Instant::now();

    std::thread::scope(|scope| {
        // Writer, stdout and stderr each on their own thread: the helper may
        // answer before it has read everything (a refusal), and either pipe
        // filling up must never stall the other.
        scope.spawn(move || {
            // A helper that dies mid-document closes the pipe; the write
            // fails with EPIPE (Rust ignores SIGPIPE) and the status below
            // says what happened.
            let _ = stdin
                .write_all(&header)
                .and_then(|()| stdin.write_all(body));
            drop(stdin);
        });
        let answer = scope.spawn(|| {
            let mut buffer = Vec::new();
            let limit = limits.max_output as u64 + 1;
            let _ = stdout.take(limit).read_to_end(&mut buffer);
            if buffer.len() > limits.max_output {
                oversized.store(true, Ordering::SeqCst);
                buffer.clear();
            }
            buffer
        });
        let diagnostics = scope.spawn(move || drain_tail(stderr));

        let outcome = supervise(slot, limits, started, &oversized);
        let answer = answer.join().unwrap_or_default();
        let tail = diagnostics.join().unwrap_or_default();
        let status = outcome?;

        if oversized.load(Ordering::SeqCst) {
            return Err(fail(
                E_TOO_LARGE,
                "the converted document is larger than NotaBene imports",
            ));
        }
        if !status.success() {
            log_crash(&status, &tail);
            return Err(fail(E_CRASHED, describe(&status)));
        }
        match serde_json::from_slice::<Response>(answer.trim_ascii_end()) {
            Ok(Response::Err(error)) => Err(error),
            Ok(answer) => Ok(answer),
            Err(_) => {
                log_crash(&status, &tail);
                Err(fail(
                    E_CRASHED,
                    "the document reader gave an answer NotaBene could not read",
                ))
            }
        }
    })
}

/// Poll the child until it exits, is cancelled, overruns its time, or floods
/// its output. The child stays in the slot throughout so `cancel` can reach it.
fn supervise(
    slot: &Slot,
    limits: &Limits,
    started: Instant,
    oversized: &AtomicBool,
) -> Result<ExitStatus, String> {
    loop {
        {
            let mut state = lock(&slot.0);
            let State::Running(child) = &mut *state else {
                return Err(fail(E_CANCELLED, "the import was cancelled"));
            };
            if let Some(status) = child.try_wait().map_err(|error| fail(E_CRASHED, error))? {
                *state = State::Idle;
                return Ok(status);
            }
            let overran = started.elapsed() > limits.timeout;
            if overran || oversized.load(Ordering::SeqCst) {
                if let State::Running(mut child) = std::mem::replace(&mut *state, State::Idle) {
                    let _ = child.kill();
                    let status = child.wait();
                    if !overran {
                        return status.map_err(|error| fail(E_CRASHED, error));
                    }
                }
                return Err(fail(E_TIMEOUT, "the document reader stopped responding"));
            }
        }
        std::thread::sleep(POLL);
    }
}

/// Read stderr to the end, keeping only its last few kilobytes.
fn drain_tail(mut stderr: impl Read) -> Vec<u8> {
    let mut tail = Vec::with_capacity(STDERR_TAIL_BYTES);
    let mut chunk = [0u8; 8192];
    loop {
        match stderr.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(read) => {
                tail.extend_from_slice(&chunk[..read]);
                if tail.len() > STDERR_TAIL_BYTES {
                    tail.drain(..tail.len() - STDERR_TAIL_BYTES);
                }
            }
        }
    }
    tail
}

fn log_crash(status: &ExitStatus, tail: &[u8]) {
    // To the app's own stderr only. It can carry a panic message quoting the
    // document, so it is never persisted or sent anywhere.
    eprintln!(
        "document reader failed ({}): {}",
        describe(status),
        String::from_utf8_lossy(tail).trim()
    );
}

fn describe(status: &ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return format!("the document reader stopped unexpectedly (signal {signal})");
        }
    }
    match status.code() {
        Some(code) => format!("the document reader stopped unexpectedly (exit {code})"),
        None => "the document reader stopped unexpectedly".into(),
    }
}
