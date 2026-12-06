//! Compacting a recording already in the library (plan §6 item 7).
//!
//! Recordings made before Compact quality existed are 64 kb/s AAC: ~43 MB a
//! lecture, ~5 GB a year, stored again in every backup. This re-encodes one at
//! 32 kb/s with macOS's `afconvert` — the same tool and the same settings the
//! hosted transcription windows already use — and checks the result before it
//! is stored: it must decode, its duration must match the original's within a
//! second, and it must be smaller.
//!
//! The result is a new asset, because the store is content-addressed. Nothing
//! here touches an attachment: repointing them is a library write, and the
//! command layer makes it (rule 1). The original is removed afterwards by
//! the ordinary garbage collection, once nothing refers to it.
//!
//! Only on an explicit request, per recording or per course — never on a
//! schedule. A re-encode is lossy, and that is the student's call.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::asr::audio::{decode_to_wav, encode_aac, pcm_layout};
use crate::db::{self, assets, location::LibraryAccess, model::Asset, DbError, DbResult, Store};

const JOBS_DIR: &str = "compact-jobs";
/// `encode_aac` writes 32 kb/s, Compact quality's rate. A recording at or
/// under this is already compact; re-encoding it would
/// lose quality for little or nothing.
const ALREADY_COMPACT: u64 = 40_000;
const DURATION_TOLERANCE_MS: u64 = 1_000;

#[derive(Debug, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "outcome"
)]
pub enum CompactOutcome {
    Compacted {
        asset: Asset,
        before_bytes: u64,
    },
    /// Nothing to gain: left as it is.
    AlreadyCompact,
}

/// The codes the webview translates (`recordingStorage.error.*`).
fn code(code: &str, detail: impl std::fmt::Display) -> DbError {
    DbError::Other(format!("{code}: {detail}"))
}

fn duration_ms(input: &Path, scratch: &Path) -> DbResult<u64> {
    decode_to_wav(input, scratch).map_err(|error| code("COMPACT_UNREADABLE", error))?;
    let duration = pcm_layout(scratch)
        .map_err(|error| code("COMPACT_UNREADABLE", error))?
        .duration_ms();
    let _ = fs::remove_file(scratch);
    Ok(duration)
}

/// The whole check-and-encode, against files, so its rules are testable apart
/// from the store. `None` when the recording is already compact.
fn compact_file(source: &Path, work: &Path) -> DbResult<Option<PathBuf>> {
    let before = fs::metadata(source)
        .map_err(|error| code("COMPACT_UNREADABLE", error))?
        .len();
    let original = duration_ms(source, &work.join("original.wav"))?;
    if original == 0 {
        return Err(code("COMPACT_UNREADABLE", "the recording has no audio"));
    }
    if before.saturating_mul(8_000) / original <= ALREADY_COMPACT {
        return Ok(None);
    }
    let output = work.join("compact.m4a");
    encode_aac(source, &output).map_err(|error| code("COMPACT_FAILED", error))?;
    let after = fs::metadata(&output)
        .map_err(|error| code("COMPACT_FAILED", error))?
        .len();
    let compacted = duration_ms(&output, &work.join("compact.wav"))?;
    if original.abs_diff(compacted) > DURATION_TOLERANCE_MS {
        return Err(code(
            "COMPACT_MISMATCH",
            format!("{original} ms became {compacted} ms"),
        ));
    }
    if after >= before {
        return Ok(None);
    }
    Ok(Some(output))
}

/// A job directory removed however the job ends; whatever a crash leaves is
/// swept at the next compaction.
struct Work(PathBuf);

impl Drop for Work {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[tauri::command]
pub async fn assets_compact_audio(
    app: AppHandle,
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    asset_id: String,
) -> DbResult<CompactOutcome> {
    store.ensure_writable()?;
    let source = crate::commands::asset_file_path(&access, &asset_id)?;
    let root = access.assets_path();
    let jobs = db::data_dir(&app)?.join(JOBS_DIR);
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let asset = assets::stat(&store, &asset_id)?
            .ok_or_else(|| code("COMPACT_UNREADABLE", "no such asset"))?;
        if !asset.mime.starts_with("audio/") {
            return Err(code("COMPACT_UNREADABLE", "not audio"));
        }
        // One compaction at a time is the UI's rule, so anything left here
        // is from a run that did not finish.
        let _ = fs::remove_dir_all(&jobs);
        let work = Work(jobs.join(&asset_id));
        fs::create_dir_all(&work.0).map_err(|error| code("COMPACT_FAILED", error))?;
        let before = u64::try_from(asset.bytes).unwrap_or(0);
        let Some(output) = compact_file(&source, &work.0)? else {
            return Ok(CompactOutcome::AlreadyCompact);
        };
        let bytes = fs::read(&output).map_err(|error| code("COMPACT_FAILED", error))?;
        let stored = crate::commands::put_asset_bytes(&store, &root, &bytes, "audio/mp4".into())?;
        Ok(CompactOutcome::Compacted {
            asset: stored,
            before_bytes: before,
        })
    })
    .await
    .map_err(|error| DbError::Other(error.to_string()))?
}

#[tauri::command]
pub fn library_list_recordings(
    store: State<'_, Store>,
) -> DbResult<Vec<crate::db::model::RecordingUsage>> {
    assets::list_recordings(&store)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::process::Command;

    /// A minute of tone at the old 64 kb/s, as a recording would be.
    fn recording(dir: &Path, bitrate: &str) -> PathBuf {
        let wav = dir.join("tone.wav");
        let status = Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"])
            .arg("/System/Library/Sounds/Submarine.aiff")
            .arg(&wav)
            .status()
            .unwrap();
        assert!(status.success());
        let m4a = dir.join(format!("source-{bitrate}.m4a"));
        let status = Command::new("/usr/bin/afconvert")
            .args(["-f", "m4af", "-d", "aac", "-b", bitrate, "-c", "1"])
            .arg(&wav)
            .arg(&m4a)
            .status()
            .unwrap();
        assert!(status.success());
        m4a
    }

    #[test]
    fn a_standard_recording_shrinks_and_keeps_its_length() {
        let dir = tempfile::tempdir().unwrap();
        let source = recording(dir.path(), "64000");
        let output = compact_file(&source, dir.path()).unwrap().unwrap();
        assert!(fs::metadata(&output).unwrap().len() < fs::metadata(&source).unwrap().len());
    }

    #[test]
    fn a_compact_recording_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let source = recording(dir.path(), "24000");
        assert!(compact_file(&source, dir.path()).unwrap().is_none());
    }
}
