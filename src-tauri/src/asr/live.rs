//! Live transcription while a lecture is recorded (1.6, off by default).
//!
//! `notabene-speech live` runs for the length of the recording. The webview
//! taps the capture graph at 16 kHz and sends PCM here a frame at a time; this
//! module owns the child the way `dictation.rs` owns its socket: a bounded
//! queue of bounded frames, a writer that frames them onto the helper's stdin,
//! a reader that checks every line the helper prints before anything is done
//! with it, cancel, an idle deadline, and a drain deadline after Stop. The
//! child is killed on cancel, on any deadline, and on quit.
//!
//! Each final result is appended to `recordings/{id}.transcript.jsonl`, beside
//! the audio, and flushed before it is shown — so a crash at minute 79 keeps
//! 79 minutes of text as well as of sound, and the recovery prompt offers both
//! back. The `MediaRecorder` file stays the source of truth: live text is only
//! ever a first draft of the transcript, and *Transcribe again* still works.
//!
//! Never a fallback: a failing helper ends live text with a named code; the
//! recording carries on, and nothing restarts it or sends the audio anywhere.

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Map, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use super::apple;

/// Two seconds of 16 kHz mono s16. The webview sends about a quarter second.
pub const MAX_FRAME_BYTES: usize = 64_000;
/// Frames waiting for the helper. Past this it is not keeping up, and live
/// text stops rather than holding the lecture in memory.
const QUEUE_FRAMES: usize = 64;
/// No audio for this long while not stopping: the webview is gone.
const IDLE_TIMEOUT: Duration = Duration::from_secs(15);
/// From start to the helper's `ready` (the model loads).
const START_TIMEOUT: Duration = Duration::from_secs(30);
/// From Stop to the helper's `done`: the last words are worth a few seconds,
/// not a hung window.
const DRAIN_DEADLINE: Duration = Duration::from_secs(10);
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_TEXT_CHARS: usize = 4_000;
const MAX_WORDS: usize = 400;
/// A transcript file larger than this is not one we wrote.
const MAX_TRANSCRIPT_BYTES: u64 = 32 * 1024 * 1024;
const STDERR_TAIL_BYTES: usize = 4096;

pub enum Frame {
    Pcm(Vec<u8>),
    End,
}

/// What another thread may do to a running session.
#[derive(Default)]
pub struct Control {
    child: Mutex<Option<Child>>,
    cancelled: AtomicBool,
}

impl Control {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut child) = self.child.lock() {
            if let Some(mut child) = child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

struct Session {
    id: String,
    frames: SyncSender<Frame>,
    control: Arc<Control>,
}

#[derive(Default)]
pub struct LiveTranscripts(Mutex<Option<Session>>);

impl LiveTranscripts {
    pub fn is_active(&self) -> bool {
        self.0
            .lock()
            .map(|session| session.is_some())
            .unwrap_or(false)
    }

    fn sender(&self, id: &str) -> Result<SyncSender<Frame>, String> {
        let session = self.0.lock().map_err(|_| "ASR_LIVE_STATE")?;
        session
            .as_ref()
            .filter(|session| session.id == id)
            .map(|session| session.frames.clone())
            .ok_or_else(|| "ASR_LIVE_CLOSED".into())
    }

    fn cancel(&self, id: Option<&str>) {
        let control = self.0.lock().ok().and_then(|session| {
            session
                .as_ref()
                .filter(|session| id.is_none_or(|id| session.id == id))
                .map(|session| session.control.clone())
        });
        if let Some(control) = control {
            control.cancel();
        }
    }
}

pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<LiveTranscripts>() {
        state.cancel(None);
    }
}

pub fn transcript_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.transcript.jsonl"))
}

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
}

fn text(value: &Value, max: usize) -> Option<String> {
    let text = value.as_str()?.trim();
    (!text.is_empty() && text.chars().count() <= max).then(|| text.to_string())
}

/// A line from the helper, checked and rebuilt field by field. The helper read
/// the microphone; nothing it prints is passed on as it came.
pub fn checked_event(line: &str) -> Option<Value> {
    let value: Value = serde_json::from_str(line).ok()?;
    match value.get("type")?.as_str()? {
        "ready" => Some(json!({ "type": "ready" })),
        "done" => Some(json!({ "type": "done" })),
        kind @ ("volatile" | "final") => {
            let start = number(value.get("start")?)?;
            let end = number(value.get("end")?)?.max(start);
            let mut event = Map::new();
            event.insert("type".into(), kind.into());
            event.insert(
                "text".into(),
                text(value.get("text")?, MAX_TEXT_CHARS)?.into(),
            );
            event.insert("start".into(), start.into());
            event.insert("end".into(), end.into());
            if kind == "final" {
                let words: Vec<Value> = value
                    .get("words")
                    .and_then(Value::as_array)
                    .map(|words| {
                        words
                            .iter()
                            .take(MAX_WORDS)
                            .filter_map(|word| {
                                let start = number(word.get("start")?)?;
                                let confidence = match word.get("confidence") {
                                    Some(Value::Number(n)) => n
                                        .as_f64()
                                        .filter(|c| (0.0..=1.0).contains(c))
                                        .map(Value::from)?,
                                    _ => Value::Null,
                                };
                                Some(json!({
                                    "text": text(word.get("text")?, 200)?,
                                    "start": start,
                                    "end": number(word.get("end")?)?.max(start),
                                    "confidence": confidence,
                                }))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                event.insert("words".into(), words.into());
            }
            Some(Value::Object(event))
        }
        _ => None,
    }
}

/// Read one line, never more than `MAX_LINE_BYTES` of it.
fn read_line(reader: &mut impl BufRead, line: &mut Vec<u8>) -> std::io::Result<usize> {
    line.clear();
    let read = reader
        .by_ref()
        .take(MAX_LINE_BYTES as u64)
        .read_until(b'\n', line)?;
    if read == MAX_LINE_BYTES && line.last() != Some(&b'\n') {
        // Too long: skip to the end of it, and report it as nothing.
        let mut rest = Vec::new();
        loop {
            rest.clear();
            let more = reader
                .by_ref()
                .take(MAX_LINE_BYTES as u64)
                .read_until(b'\n', &mut rest)?;
            if more == 0 || rest.last() == Some(&b'\n') {
                break;
            }
        }
        line.clear();
        return Ok(read);
    }
    Ok(read)
}

pub struct LiveRun<'a> {
    pub program: &'a Path,
    pub args: &'a [String],
    pub transcript: &'a Path,
}

/// Run the helper until it says `done`, fails, or is stopped. `emit` gets each
/// checked event; finals are on disk before it does.
pub fn run(
    live: LiveRun<'_>,
    frames: Receiver<Frame>,
    control: &Control,
    emit: impl Fn(Value) + Send + Sync,
) -> Result<(), String> {
    let mut child = Command::new(live.program)
        .args(live.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("ASR_UNSUPPORTED: {error}"))?;
    let (Some(mut stdin), Some(stdout), Some(mut stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        let _ = child.kill();
        return Err("ASR_LIVE_FAILED: the speech helper has no pipes".into());
    };
    {
        let mut slot = control.child.lock().map_err(|_| "ASR_LIVE_STATE")?;
        if control.cancelled.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("ASR_LIVE_CANCELLED".into());
        }
        *slot = Some(child);
    }

    let started = Instant::now();
    let idle = Arc::new(AtomicBool::new(false));
    let ready = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));
    // Milliseconds after `started` at which the end of input was sent; 0 = not yet.
    let ended_at = Arc::new(AtomicU64::new(0));

    // Writer: detached, because a frame queue the webview still holds can
    // keep it waiting; it ends when the queue closes or the pipe does.
    {
        let (idle, ended_at) = (idle.clone(), ended_at.clone());
        std::thread::spawn(move || loop {
            match frames.recv_timeout(IDLE_TIMEOUT) {
                Ok(Frame::Pcm(pcm)) => {
                    let header = (pcm.len() as u32).to_le_bytes();
                    if stdin
                        .write_all(&header)
                        .and_then(|()| stdin.write_all(&pcm))
                        .is_err()
                    {
                        return;
                    }
                }
                Ok(Frame::End) => {
                    let _ = stdin
                        .write_all(&0u32.to_le_bytes())
                        .and_then(|()| stdin.flush());
                    ended_at.store(
                        started.elapsed().as_millis().max(1) as u64,
                        Ordering::SeqCst,
                    );
                    return;
                }
                Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected) => {
                    idle.store(true, Ordering::SeqCst);
                    return;
                }
            }
        });
    }

    let outcome = std::thread::scope(|scope| {
        let reader = scope.spawn(|| -> Result<(), String> {
            let mut file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(live.transcript)
                .map_err(|error| format!("ASR_LIVE_STORAGE: {error}"))?;
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            while read_line(&mut reader, &mut line).map_err(|e| format!("ASR_LIVE_FAILED: {e}"))?
                > 0
            {
                let Some(event) = checked_event(String::from_utf8_lossy(&line).trim()) else {
                    continue;
                };
                match event["type"].as_str() {
                    Some("ready") => ready.store(true, Ordering::SeqCst),
                    Some("done") => {
                        done.store(true, Ordering::SeqCst);
                        continue;
                    }
                    Some("final") => {
                        // On disk before it is on screen.
                        writeln!(file, "{event}")
                            .and_then(|()| file.flush())
                            .map_err(|error| format!("ASR_LIVE_STORAGE: {error}"))?;
                    }
                    _ => {}
                }
                emit(event);
            }
            Ok(())
        });
        let tail = scope.spawn(move || {
            let mut tail = Vec::new();
            let mut chunk = [0u8; 4096];
            while let Ok(read) = stderr.read(&mut chunk) {
                if read == 0 {
                    break;
                }
                tail.extend_from_slice(&chunk[..read]);
                if tail.len() > STDERR_TAIL_BYTES {
                    tail.drain(..tail.len() - STDERR_TAIL_BYTES);
                }
            }
            String::from_utf8_lossy(&tail).into_owned()
        });

        let status = supervise(control, started, &idle, &ready, &ended_at);
        let read = reader
            .join()
            .unwrap_or_else(|_| Err("ASR_LIVE_FAILED".into()));
        let tail = tail.join().unwrap_or_default();
        match status {
            Err(error) => Err(error),
            Ok(status) if status.success() && done.load(Ordering::SeqCst) => read,
            Ok(status) if status.success() => {
                read?;
                Err("ASR_LIVE_FAILED: the speech helper ended without finishing".into())
            }
            Ok(_) if tail.contains("\"error\"") => Err(apple::helper_error(&tail)),
            Ok(status) => Err(format!("ASR_LIVE_CRASHED: {}", describe(&status))),
        }
    });
    outcome
}

fn supervise(
    control: &Control,
    started: Instant,
    idle: &AtomicBool,
    ready: &AtomicBool,
    ended_at: &AtomicU64,
) -> Result<ExitStatus, String> {
    loop {
        {
            let mut slot = control.child.lock().map_err(|_| "ASR_LIVE_STATE")?;
            let Some(child) = slot.as_mut() else {
                return Err("ASR_LIVE_CANCELLED".into());
            };
            if let Some(status) = child
                .try_wait()
                .map_err(|e| format!("ASR_LIVE_FAILED: {e}"))?
            {
                slot.take();
                return Ok(status);
            }
            let ended = ended_at.load(Ordering::SeqCst);
            let failure = if idle.load(Ordering::SeqCst) {
                Some("ASR_LIVE_TIMEOUT: no audio arrived")
            } else if !ready.load(Ordering::SeqCst) && started.elapsed() > START_TIMEOUT {
                Some("ASR_LIVE_TIMEOUT: the speech helper did not start")
            } else if ended > 0 && started.elapsed() > Duration::from_millis(ended) + DRAIN_DEADLINE
            {
                Some("ASR_LIVE_DRAIN: the last words did not arrive in time")
            } else {
                None
            };
            if let Some(failure) = failure {
                if let Some(mut child) = slot.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                return Err(failure.into());
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn describe(status: &ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return format!("the speech helper stopped (signal {signal})");
        }
    }
    format!("the speech helper stopped ({status})")
}

/// The finals written for a recording, in order. A torn last line (the crash
/// itself) and anything that does not check out are skipped.
pub fn read_transcript(path: &Path) -> Result<Vec<Value>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("ASR_LIVE_STORAGE: {error}")),
    };
    let mut reader = BufReader::new(file.take(MAX_TRANSCRIPT_BYTES));
    let mut line = Vec::new();
    let mut finals = Vec::new();
    while read_line(&mut reader, &mut line).map_err(|e| format!("ASR_LIVE_STORAGE: {e}"))? > 0 {
        if let Some(event) = checked_event(String::from_utf8_lossy(&line).trim()) {
            if event["type"] == "final" {
                finals.push(event);
            }
        }
    }
    Ok(finals)
}

pub fn count_transcript_lines(path: &Path) -> u32 {
    read_transcript(path)
        .map(|finals| finals.len() as u32)
        .unwrap_or(0)
}

fn recordings_dir(app: &AppHandle) -> Result<PathBuf, String> {
    crate::recording::directory(app).map_err(|error| error.to_string())
}

fn check_context(context: &[String]) -> Result<(), String> {
    if context.len() > 100
        || context
            .iter()
            .any(|term| term.is_empty() || term.chars().count() > 100)
    {
        return Err("ASR_LIVE_INPUT: too many or too long vocabulary terms".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn asr_live_start(
    app: AppHandle,
    state: State<'_, LiveTranscripts>,
    recordings: State<'_, crate::recording::ActiveRecordings>,
    dictation: State<'_, crate::dictation::DictationState>,
    id: String,
    locale: String,
    context: Vec<String>,
    output: Channel<Value>,
) -> Result<(), String> {
    crate::recording::check_id(&id).map_err(|_| "ASR_LIVE_INPUT: invalid recording id")?;
    apple::check_locale(&locale).map_err(|error| format!("ASR_LIVE_INPUT: {error}"))?;
    check_context(&context)?;
    // The transcript file belongs to a recording this process is writing.
    if !recordings.contains(&id) {
        return Err("ASR_LIVE_INPUT: that recording is not running".into());
    }
    if dictation.is_active() {
        return Err("ASR_LIVE_BUSY".into());
    }
    let program = apple::helper_path()?;
    let transcript = transcript_path(&recordings_dir(&app)?, &id);
    let (frames, queue) = mpsc::sync_channel(QUEUE_FRAMES);
    let control = Arc::new(Control::default());
    {
        let mut session = state.0.lock().map_err(|_| "ASR_LIVE_STATE")?;
        if session.is_some() {
            return Err("ASR_LIVE_BUSY".into());
        }
        *session = Some(Session {
            id: id.clone(),
            frames,
            control: control.clone(),
        });
    }
    let mut args = vec!["live".to_string(), "--locale".into(), locale];
    for term in context {
        args.push("--context".into());
        args.push(term);
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        run(
            LiveRun {
                program: &program,
                args: &args,
                transcript: &transcript,
            },
            queue,
            &control,
            move |event| {
                let _ = output.send(event);
            },
        )
    })
    .await
    .map_err(|error| format!("ASR_LIVE_FAILED: {error}"))?;
    if let Ok(mut session) = state.0.lock() {
        if session.as_ref().is_some_and(|session| session.id == id) {
            *session = None;
        }
    }
    result
}

#[tauri::command]
pub fn asr_live_audio(
    state: State<'_, LiveTranscripts>,
    id: String,
    data: String,
) -> Result<(), String> {
    if data.len() > MAX_FRAME_BYTES.div_ceil(3) * 4 {
        return Err("ASR_LIVE_INPUT: frame too large".into());
    }
    let pcm = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "ASR_LIVE_INPUT: not base64")?;
    if pcm.is_empty() || pcm.len() % 2 != 0 || pcm.len() > MAX_FRAME_BYTES {
        return Err("ASR_LIVE_INPUT: not 16-bit PCM".into());
    }
    match state.sender(&id)?.try_send(Frame::Pcm(pcm)) {
        Ok(()) => Ok(()),
        // The helper is not keeping up. Stop live text rather than hold the
        // lecture in memory; the recording is unaffected.
        Err(TrySendError::Full(_)) => {
            state.cancel(Some(&id));
            Err("ASR_LIVE_BACKPRESSURE".into())
        }
        Err(TrySendError::Disconnected(_)) => Err("ASR_LIVE_CLOSED".into()),
    }
}

/// End of input: the helper finishes the last words, within `DRAIN_DEADLINE`.
#[tauri::command]
pub async fn asr_live_stop(state: State<'_, LiveTranscripts>, id: String) -> Result<(), String> {
    let sender = state.sender(&id)?;
    tauri::async_runtime::spawn_blocking(move || sender.send(Frame::End))
        .await
        .map_err(|error| format!("ASR_LIVE_FAILED: {error}"))?
        .map_err(|_| "ASR_LIVE_CLOSED".into())
}

#[tauri::command]
pub fn asr_live_cancel(state: State<'_, LiveTranscripts>, id: String) {
    state.cancel(Some(&id));
}

/// The finals on disk for a recording: the recovery prompt's second half.
#[tauri::command]
pub fn asr_live_transcript(app: AppHandle, id: String) -> Result<Vec<Value>, String> {
    crate::recording::check_id(&id).map_err(|_| "ASR_LIVE_INPUT: invalid recording id")?;
    read_transcript(&transcript_path(&recordings_dir(&app)?, &id))
}

/// Forget a recording's live text once it is in a note (or was declined).
#[tauri::command]
pub fn asr_live_discard(app: AppHandle, id: String) -> Result<(), String> {
    crate::recording::check_id(&id).map_err(|_| "ASR_LIVE_INPUT: invalid recording id")?;
    match fs::remove_file(transcript_path(&recordings_dir(&app)?, &id)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("ASR_LIVE_STORAGE: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn temp_dir(label: &str) -> TempDir {
        let dir = std::env::temp_dir().join(format!(
            "notabene-live-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    /// This test binary, re-run to play the helper (`stand_in_*` below).
    fn stand_in(name: &str) -> (PathBuf, Vec<String>) {
        (
            std::env::current_exe().unwrap(),
            vec![
                format!("asr::live::tests::stand_in_{name}"),
                "--exact".into(),
                "--ignored".into(),
                "--nocapture".into(),
                "--test-threads=1".into(),
            ],
        )
    }

    fn start(
        name: &str,
        dir: &Path,
    ) -> (
        SyncSender<Frame>,
        Arc<Control>,
        std::thread::JoinHandle<Result<(), String>>,
        Arc<Mutex<Vec<Value>>>,
    ) {
        let (program, args) = stand_in(name);
        let transcript = transcript_path(dir, "rec-1");
        let (frames, queue) = mpsc::sync_channel(QUEUE_FRAMES);
        let control = Arc::new(Control::default());
        let events = Arc::new(Mutex::new(Vec::new()));
        let handle = {
            let (control, events) = (control.clone(), events.clone());
            std::thread::spawn(move || {
                run(
                    LiveRun {
                        program: &program,
                        args: &args,
                        transcript: &transcript,
                    },
                    queue,
                    &control,
                    move |e| events.lock().unwrap().push(e),
                )
            })
        };
        (frames, control, handle, events)
    }

    #[test]
    fn frames_go_in_and_finals_come_out_on_disk_first() {
        let dir = temp_dir("normal");
        let (frames, _control, handle, events) = start("echo", &dir.0);
        for _ in 0..3 {
            frames.send(Frame::Pcm(vec![0u8; 8000])).unwrap();
        }
        frames.send(Frame::End).unwrap();
        handle.join().unwrap().unwrap();
        let events = events.lock().unwrap();
        let kinds: Vec<_> = events
            .iter()
            .map(|e| e["type"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(kinds, ["ready", "volatile", "final", "final"]);
        let finals = read_transcript(&transcript_path(&dir.0, "rec-1")).unwrap();
        assert_eq!(finals.len(), 2);
        // The stand-in reports how much audio it was given: 3 × 4000 samples.
        assert_eq!(finals[1]["text"], "heard 12000 samples");
        assert_eq!(finals[0]["words"][0]["confidence"], 0.42);
    }

    #[test]
    fn a_crashing_helper_is_a_named_error_and_its_finals_are_kept() {
        let dir = temp_dir("crash");
        let (frames, _control, handle, _) = start("crash_after_final", &dir.0);
        frames.send(Frame::Pcm(vec![0u8; 320])).unwrap();
        let error = handle.join().unwrap().unwrap_err();
        assert!(error.starts_with("ASR_LIVE_CRASHED"), "{error}");
        assert_eq!(
            read_transcript(&transcript_path(&dir.0, "rec-1"))
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn cancel_kills_the_helper() {
        let dir = temp_dir("cancel");
        let (_frames, control, handle, _) = start("hang", &dir.0);
        std::thread::sleep(Duration::from_millis(300));
        let started = Instant::now();
        control.cancel();
        let error = handle.join().unwrap().unwrap_err();
        assert_eq!(error, "ASR_LIVE_CANCELLED");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn stop_drains_then_kills_a_helper_that_never_finishes() {
        let dir = temp_dir("drain");
        let (frames, _control, handle, events) = start("never_done", &dir.0);
        frames.send(Frame::End).unwrap();
        let started = Instant::now();
        let error = handle.join().unwrap().unwrap_err();
        assert!(error.starts_with("ASR_LIVE_DRAIN"), "{error}");
        let waited = started.elapsed();
        assert!(
            waited >= DRAIN_DEADLINE - Duration::from_millis(500)
                && waited < DRAIN_DEADLINE + Duration::from_secs(5),
            "{waited:?}"
        );
        assert_eq!(events.lock().unwrap()[0]["type"], "ready");
    }

    #[test]
    fn a_session_the_webview_abandoned_ends() {
        let dir = temp_dir("abandoned");
        let (frames, _control, handle, _) = start("hang", &dir.0);
        drop(frames); // the webview is gone: no audio, no Stop
        let error = handle.join().unwrap().unwrap_err();
        assert!(error.starts_with("ASR_LIVE_TIMEOUT"), "{error}");
    }

    #[test]
    fn nothing_the_helper_prints_passes_unchecked() {
        assert!(checked_event("running 1 test").is_none());
        assert!(checked_event(r#"{"type":"final","text":"","start":0,"end":1}"#).is_none());
        assert!(checked_event(r#"{"type":"final","text":"x","start":-1,"end":1}"#).is_none());
        assert!(checked_event(r#"{"type":"exec","cmd":"rm"}"#).is_none());
        let event = checked_event(
            r#"{"type":"final","text":" Bonjour ","start":1.5,"end":1.0,"extra":true,"words":[{"text":"Bonjour","start":1.5,"end":2,"confidence":7}]}"#,
        )
        .unwrap();
        assert_eq!(event["text"], "Bonjour");
        assert_eq!(event["end"], 1.5, "an end before the start is clamped");
        assert!(event.get("extra").is_none());
        assert_eq!(
            event["words"].as_array().unwrap().len(),
            0,
            "a confidence of 7 is not one"
        );
        assert!(checked_event(&format!(
            r#"{{"type":"volatile","text":"{}","start":0,"end":1}}"#,
            "a".repeat(MAX_TEXT_CHARS + 1)
        ))
        .is_none());
    }

    #[test]
    fn a_torn_last_line_is_skipped_on_recovery() {
        let dir = temp_dir("torn");
        let path = transcript_path(&dir.0, "rec-1");
        fs::write(
            &path,
            "{\"type\":\"final\",\"text\":\"One\",\"start\":0,\"end\":1,\"words\":[]}\n{\"type\":\"final\",\"text\":\"Tw",
        )
        .unwrap();
        assert_eq!(read_transcript(&path).unwrap().len(), 1);
        assert_eq!(count_transcript_lines(&path), 1);
        assert!(read_transcript(&dir.0.join("missing.jsonl"))
            .unwrap()
            .is_empty());
    }

    // -- Stand-ins: read framed PCM on stdin like `notabene-speech live`. -----

    fn frames_from_stdin(mut on_frame: impl FnMut(usize)) {
        let mut input = std::io::stdin().lock();
        loop {
            let mut header = [0u8; 4];
            if input.read_exact(&mut header).is_err() {
                return;
            }
            let count = u32::from_le_bytes(header) as usize;
            if count == 0 {
                return;
            }
            let mut pcm = vec![0u8; count];
            if input.read_exact(&mut pcm).is_err() {
                return;
            }
            on_frame(count / 2);
        }
    }

    fn say(value: Value) {
        let mut out = std::io::stdout().lock();
        // libtest has printed `test … ` with no newline before the stand-in
        // runs; start on a line of our own, as the real helper always does.
        let _ = writeln!(out, "\n{value}");
        let _ = out.flush();
    }

    #[test]
    #[ignore = "stand-in helper, run as a child process"]
    fn stand_in_echo() {
        say(json!({"type":"ready"}));
        let samples = AtomicUsize::new(0);
        let mut first = true;
        frames_from_stdin(|count| {
            samples.fetch_add(count, Ordering::SeqCst);
            if first {
                first = false;
                say(json!({"type":"volatile","text":"hea","start":0.0,"end":0.25}));
                say(json!({"type":"final","text":"heard","start":0.0,"end":0.25,
                    "words":[{"text":"heard","start":0.0,"end":0.25,"confidence":0.42}]}));
            }
        });
        let total = samples.load(Ordering::SeqCst);
        say(
            json!({"type":"final","text":format!("heard {total} samples"),"start":0.25,"end":0.75,"words":[]}),
        );
        say(json!({"type":"done"}));
    }

    #[test]
    #[ignore = "stand-in helper, run as a child process"]
    fn stand_in_crash_after_final() {
        say(json!({"type":"ready"}));
        frames_from_stdin(|_| {
            say(json!({"type":"final","text":"before the crash","start":0.0,"end":0.1,"words":[]}));
            std::process::abort();
        });
    }

    #[test]
    #[ignore = "stand-in helper, run as a child process"]
    fn stand_in_hang() {
        say(json!({"type":"ready"}));
        std::thread::sleep(Duration::from_secs(3600));
    }

    #[test]
    #[ignore = "stand-in helper, run as a child process"]
    fn stand_in_never_done() {
        say(json!({"type":"ready"}));
        frames_from_stdin(|_| {});
        std::thread::sleep(Duration::from_secs(3600));
    }
}
