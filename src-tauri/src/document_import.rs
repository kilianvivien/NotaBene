//! Local document extraction, in a helper process.
//!
//! The parsing itself -- AnyDoc, pdf-inspector, and the Markdown renderer --
//! runs in `notabene-docparse` (`src-tauri/docparse/helper`), never in this
//! process: they read untrusted binaries, and a stack overflow or an abort in
//! them used to end NotaBene (security finding 12). This module only decodes
//! what the webview sent, hands the bytes to the helper over its stdin, and
//! returns its answer. The webview's contract is unchanged: the same commands,
//! the same `code:message` errors, the same document shape.
//!
//! What the helper may do to us is bounded in
//! `notabene_docparse_client::supervisor`: input, output, time, and stderr.
//! A crash, a hang or a flood comes back as a named error
//! (`parser_crashed`, `parser_timeout`, `too_large`) that the webview
//! translates. There is no fallback to parsing here; the app does not link a
//! parser to fall back to.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use base64::Engine;
use notabene_docparse_client::protocol::{ImportedDocument, OcrPageText, Request};
use notabene_docparse_client::supervisor::{self, Helper, Limits, Slot};
use tauri::{AppHandle, Manager, State};

#[cfg_attr(test, allow(dead_code))]
const HELPER: &str = "notabene-docparse";

/// The conversions in flight, by the id the webview chose for each, so
/// `document_import_cancel` and quitting can kill them.
#[derive(Default)]
pub struct DocumentJobs(
    Mutex<HashMap<String, Slot>>,
    /// Cancels that named no running job: the job may be about to start (its
    /// document is still crossing IPC) or have just finished. Bounded.
    Mutex<VecDeque<String>>,
);

const REMEMBERED_CANCELS: usize = 32;

impl DocumentJobs {
    fn register(&self, job_id: &str) -> Result<Slot, String> {
        let slot = Slot::default();
        let mut jobs = self
            .0
            .lock()
            .map_err(|_| "document import state poisoned")?;
        // A reused id would orphan the first run's child from cancel.
        if jobs.contains_key(job_id) {
            return Err("read_failed:that import is already running".into());
        }
        if let Ok(mut early) = self.1.lock() {
            if let Some(index) = early.iter().position(|id| id == job_id) {
                early.remove(index);
                slot.cancel();
            }
        }
        jobs.insert(job_id.to_string(), slot.clone());
        Ok(slot)
    }

    fn finish(&self, job_id: &str) {
        if let Ok(mut jobs) = self.0.lock() {
            jobs.remove(job_id);
        }
    }

    fn cancel(&self, job_id: &str) {
        // The lock is held while an unknown id is remembered, so a job cannot
        // register in between and miss it.
        let Ok(jobs) = self.0.lock() else { return };
        if let Some(slot) = jobs.get(job_id).cloned() {
            drop(jobs);
            slot.cancel();
        } else if let Ok(mut early) = self.1.lock() {
            if early.len() == REMEMBERED_CANCELS {
                early.pop_front();
            }
            early.push_back(job_id.to_string());
        }
    }

    /// On quit: nothing the helper is doing can be delivered any more.
    pub fn cancel_all(&self) {
        let slots: Vec<Slot> = self
            .0
            .lock()
            .map(|jobs| jobs.values().cloned().collect())
            .unwrap_or_default();
        for slot in slots {
            slot.cancel();
        }
    }
}

pub fn init(app: &AppHandle) {
    app.manage(DocumentJobs::default());
}

pub fn shutdown(app: &AppHandle) {
    if let Some(jobs) = app.try_state::<DocumentJobs>() {
        jobs.cancel_all();
    }
}

/// Beside the app's own executable, where Tauri puts an external binary --
/// in the bundle and under `target/` in development.
fn helper() -> Result<Helper, String> {
    #[cfg(test)]
    {
        Ok(Helper::new(env!("NOTABENE_DOCPARSE_BUILT")))
    }
    #[cfg(not(test))]
    {
        let exe = std::env::current_exe()
            .map_err(|error| format!("{}:{error}", supervisor::E_UNAVAILABLE))?;
        let path = exe
            .parent()
            .map(|dir| dir.join(HELPER))
            .filter(|path| path.is_file())
            .ok_or_else(|| {
                format!(
                    "{}:the document reader is missing from this build",
                    supervisor::E_UNAVAILABLE
                )
            })?;
        Ok(Helper::new(path))
    }
}

/// Job ids come from the webview; keep them to an identifier alphabet.
fn check_job_id(id: &str) -> Result<(), String> {
    let valid = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'));
    if valid {
        Ok(())
    } else {
        Err("read_failed:invalid import id".into())
    }
}

fn decode(data: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|error| format!("read_failed:invalid document data: {error}"))
}

/// One conversion, on a blocking thread, registered for cancel when the
/// webview named it.
async fn run(
    jobs: &DocumentJobs,
    job_id: Option<String>,
    request: impl FnOnce(u64) -> Request + Send + 'static,
    data: String,
) -> Result<ImportedDocument, String> {
    if let Some(id) = &job_id {
        check_job_id(id)?;
    }
    let slot = match &job_id {
        Some(id) => jobs.register(id)?,
        None => Slot::default(),
    };
    let helper = helper();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let helper = helper?;
        let bytes = decode(&data)?;
        drop(data);
        let request = request(bytes.len() as u64);
        supervisor::run(&helper, &request, &bytes, &Limits::default(), &slot)
    })
    .await
    .map_err(|error| format!("conversion_failed:{error}"));
    if let Some(id) = &job_id {
        jobs.finish(id);
    }
    result?
}

#[tauri::command]
pub async fn document_import_bytes(
    jobs: State<'_, DocumentJobs>,
    data: String,
    filename: String,
    job_id: Option<String>,
) -> Result<ImportedDocument, String> {
    run(
        &jobs,
        job_id,
        move |length| Request::Convert { filename, length },
        data,
    )
    .await
}

/// Re-convert a PDF with the scanned pages already read.
///
/// Separate from `document_import_bytes` rather than a flag on it: this one
/// can only be reached after an `ocr_required` failure the student answered,
/// and folding it in would put an optional page list on every import.
#[tauri::command]
pub async fn document_import_pdf_ocr(
    jobs: State<'_, DocumentJobs>,
    data: String,
    filename: String,
    pages: Vec<OcrPageText>,
    job_id: Option<String>,
) -> Result<ImportedDocument, String> {
    run(
        &jobs,
        job_id,
        move |length| Request::ConvertPdfWithOcr {
            filename,
            length,
            pages,
        },
        data,
    )
    .await
}

/// Kill a conversion the student walked away from. Unknown ids are fine: the
/// run may have finished a moment ago.
#[tauri::command]
pub fn document_import_cancel(jobs: State<'_, DocumentJobs>, job_id: String) {
    if check_job_id(&job_id).is_err() {
        return;
    }
    jobs.cancel(&job_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(filename: &str, body: &[u8]) -> Result<ImportedDocument, String> {
        let request = Request::Convert {
            filename: filename.into(),
            length: body.len() as u64,
        };
        supervisor::run(
            &helper()?,
            &request,
            body,
            &Limits::default(),
            &Slot::default(),
        )
    }

    #[test]
    fn imports_plain_markdown_through_the_helper() {
        let imported = convert("week-four.md", b"# Week four\n\nNotes").unwrap();
        assert_eq!(imported.source.format, "markdown");
        assert_eq!(imported.metadata.title, "week-four");
        assert_eq!(imported.diagnostics.parser, "plain-text");
    }

    #[test]
    fn imports_signatureless_csv_by_extension_through_the_helper() {
        let imported = convert("dates.csv", b"year,event\n1789,revolution").unwrap();
        assert_eq!(imported.source.format, "csv");
        assert!(imported.markdown.contains("1789"));
        assert_eq!(imported.diagnostics.parser, "anydoc");
    }

    #[test]
    fn a_cancelled_job_is_killed_and_forgotten() {
        let jobs = DocumentJobs::default();
        let slot = jobs.register("job-1").unwrap();
        assert!(
            jobs.register("job-1").is_err(),
            "a reused id must not orphan a child"
        );
        jobs.cancel("job-1");
        let request = Request::Convert {
            filename: "a.md".into(),
            length: 1,
        };
        let error = supervisor::run(
            &helper().unwrap(),
            &request,
            b"a",
            &Limits::default(),
            &slot,
        )
        .unwrap_err();
        assert!(error.starts_with("cancelled:"), "{error}");
        jobs.finish("job-1");
        assert!(jobs.register("job-1").is_ok());
    }

    #[test]
    fn a_cancel_that_arrives_before_its_job_still_stops_it() {
        let jobs = DocumentJobs::default();
        jobs.cancel("early");
        let slot = jobs.register("early").unwrap();
        let request = Request::Convert {
            filename: "a.md".into(),
            length: 1,
        };
        let limits = Limits::default();
        let error =
            supervisor::run(&helper().unwrap(), &request, b"a", &limits, &slot).unwrap_err();
        assert!(error.starts_with("cancelled:"), "{error}");
    }

    #[test]
    fn job_ids_stay_identifiers() {
        assert!(check_job_id("import-3f9a_1").is_ok());
        for bad in ["", "../x", "a b", &"a".repeat(65)] {
            assert!(check_job_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn rejects_data_that_is_not_base64_with_the_old_code() {
        assert!(decode("not base64!")
            .unwrap_err()
            .starts_with("read_failed:"));
    }
}
