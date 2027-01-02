//! Version 1 archives. Only metadata crosses IPC. Asset hashes are checked
//! against bytes read back from disk before publication and during restore.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use crate::db::{location::LibraryAccess, model::Library, transfer, DbError, DbResult, Store};
use crate::grants::Grants;

const MAX_METADATA: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 250_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    format_version: u32,
    created_at: String,
    app_version: String,
    schema_version: i64,
    library_path: String,
    library_sha256: Option<String>,
    assets: Vec<Entry>,
    #[serde(default)]
    missing_assets: Vec<String>,
    counts: Counts,
}

#[derive(Serialize, Deserialize)]
struct Counts {
    courses: usize,
    notes: usize,
    assets: usize,
    snapshots: usize,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    path: String,
    mime: String,
    bytes: u64,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    manifest_json: String,
    library_json: String,
    fingerprint: String,
}

fn failure(error: impl std::fmt::Display) -> DbError {
    DbError::Other(error.to_string())
}

/// What a long backup or restore reports, and how it is stopped (plan §6
/// item 2). A 5 GB library takes minutes to archive; the student sees how
/// far it has got and can stop it. Stopping is always safe: an unfinished
/// archive is a temporary file that is dropped, and an unfinished restore has
/// only written content-addressed assets, which change nothing until the
/// library is imported and are collected as garbage if it never is.
pub(crate) struct Job {
    cancel: Arc<AtomicBool>,
    report: Box<dyn Fn(&'static str, u64, u64) + Send>,
    last: Mutex<Option<Instant>>,
}

const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);
pub(crate) const CANCELLED: &str = "Backup cancelled";

impl Job {
    /// No reporting and no way to stop: the benchmark and the tests.
    pub(crate) fn silent() -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            report: Box::new(|_, _, _| {}),
            last: Mutex::new(None),
        }
    }

    fn check(&self) -> DbResult<()> {
        if self.cancel.load(Ordering::Relaxed) {
            Err(failure(CANCELLED))
        } else {
            Ok(())
        }
    }

    /// Throttled, so a 64 KiB read loop does not flood the event channel;
    /// the end of a phase always reports.
    fn progress(&self, phase: &'static str, done: u64, total: u64) {
        let mut last = self
            .last
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let now = Instant::now();
        if done < total && last.is_some_and(|at| now.duration_since(at) < PROGRESS_INTERVAL) {
            return;
        }
        *last = Some(now);
        (self.report)(phase, done, total);
    }
}

/// The cancel flags of the jobs running now, by the id the webview gave.
#[derive(Default)]
pub struct BackupJobs(Mutex<std::collections::HashMap<String, Arc<AtomicBool>>>);

impl BackupJobs {
    fn start(&self, app: &AppHandle, job_id: Option<String>) -> (Job, Option<JobGuard<'_>>) {
        let Some(id) = job_id.filter(|id| !id.is_empty() && id.len() <= 64) else {
            return (Job::silent(), None);
        };
        let cancel = Arc::new(AtomicBool::new(false));
        self.0
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .insert(id.clone(), Arc::clone(&cancel));
        let app = app.clone();
        let event_id = id.clone();
        let job = Job {
            cancel,
            report: Box::new(move |phase, done, total| {
                let _ = app.emit(
                    PROGRESS_EVENT,
                    Progress {
                        job_id: &event_id,
                        phase,
                        done,
                        total,
                    },
                );
            }),
            last: Mutex::new(None),
        };
        (job, Some(JobGuard { jobs: self, id }))
    }
}

/// Removes a job's flag however the command ends.
struct JobGuard<'a> {
    jobs: &'a BackupJobs,
    id: String,
}

impl Drop for JobGuard<'_> {
    fn drop(&mut self) {
        self.jobs
            .0
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .remove(&self.id);
    }
}

const PROGRESS_EVENT: &str = "backup-progress";

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress<'a> {
    job_id: &'a str,
    phase: &'static str,
    done: u64,
    total: u64,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn asset_path(id: &str) -> DbResult<String> {
    if id.len() != 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(failure("invalid backup asset id"));
    }
    Ok(format!("{}/{id}", &id[..2]))
}

fn backup_destination(path: &str) -> DbResult<&Path> {
    if !path.ends_with(".notabene-backup") {
        return Err(failure("invalid backup filename"));
    }
    Ok(Path::new(path))
}

fn read_metadata(archive: &mut ZipArchive<File>, name: &str) -> DbResult<String> {
    let entry = archive.by_name(name).map_err(failure)?;
    if entry.size() > MAX_METADATA {
        return Err(failure(format!("Backup {name} is too large")));
    }
    let mut text = String::new();
    entry
        .take(MAX_METADATA + 1)
        .read_to_string(&mut text)
        .map_err(failure)?;
    if text.len() as u64 > MAX_METADATA {
        return Err(failure(format!("Backup {name} is too large")));
    }
    Ok(text)
}

fn inspect_metadata(archive: &mut ZipArchive<File>) -> DbResult<(Manifest, Inspection)> {
    let manifest_json = read_metadata(archive, "manifest.json")?;
    let manifest: Manifest = serde_json::from_str(&manifest_json)?;
    if manifest.format != "notabene-backup"
        || manifest.format_version != 1
        || manifest.library_path != "library.json"
        || manifest.assets.len() > MAX_ENTRIES
    {
        return Err(failure("Invalid NotaBene backup manifest"));
    }
    let library_json = read_metadata(archive, &manifest.library_path)?;
    let library_hash = digest(library_json.as_bytes());
    if manifest
        .library_sha256
        .as_ref()
        .is_some_and(|expected| *expected != library_hash)
    {
        return Err(failure("Backup library failed integrity validation"));
    }
    let fingerprint = format!("{}:{library_hash}", digest(manifest_json.as_bytes()));
    Ok((
        manifest,
        Inspection {
            manifest_json,
            library_json,
            fingerprint,
        },
    ))
}

fn open_archive(file: File) -> DbResult<ZipArchive<File>> {
    let archive = ZipArchive::new(file).map_err(failure)?;
    if archive.len() > MAX_ENTRIES + 2 {
        return Err(failure("Backup contains too many entries"));
    }
    Ok(archive)
}

fn verify_asset(
    archive: &mut ZipArchive<File>,
    entry: &Entry,
    mut output: impl Write,
    job: &Job,
    phase: &'static str,
    (done, total): (&mut u64, u64),
) -> DbResult<()> {
    let file = archive.by_name(&entry.path).map_err(failure)?;
    if file.size() != entry.bytes {
        return Err(failure(format!(
            "Backup asset {} has the wrong length",
            entry.id
        )));
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    let mut file = file.take(entry.bytes.saturating_add(1));
    let mut size = 0;
    loop {
        job.check()?;
        let read = file.read(&mut buffer).map_err(failure)?;
        if read == 0 {
            break;
        }
        size += read as u64;
        *done += read as u64;
        job.progress(phase, *done, total);
        if size > entry.bytes {
            return Err(failure(format!(
                "Backup asset {} exceeded its declared length",
                entry.id
            )));
        }
        hash.update(&buffer[..read]);
        output.write_all(&buffer[..read]).map_err(failure)?;
    }
    if size != entry.bytes || format!("{:x}", hash.finalize()) != entry.id {
        return Err(failure(format!(
            "Backup asset {} failed integrity validation",
            entry.id
        )));
    }
    Ok(())
}

fn asset_bytes(manifest: &Manifest) -> u64 {
    manifest.assets.iter().map(|asset| asset.bytes).sum()
}

fn verify_assets(
    archive: &mut ZipArchive<File>,
    manifest: &Manifest,
    job: &Job,
    phase: &'static str,
) -> DbResult<()> {
    let mut ids = HashSet::new();
    let total = asset_bytes(manifest);
    let mut done = 0;
    for asset in &manifest.assets {
        asset_path(&asset.id)?;
        if !ids.insert(&asset.id) {
            return Err(failure("Backup contains a duplicate asset"));
        }
        verify_asset(archive, asset, io::sink(), job, phase, (&mut done, total))?;
    }
    job.progress(phase, total, total);
    Ok(())
}

/// Refuse broken references before publishing an archive or importing one.
fn validate_references(library: &Library) -> DbResult<()> {
    let courses: HashSet<_> = library
        .courses
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    let sections: HashSet<_> = library
        .sections
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    let notes: HashSet<_> = library.notes.iter().map(|item| item.id.as_str()).collect();
    let tags: HashSet<_> = library.tags.iter().map(|item| item.id.as_str()).collect();
    let assets: HashSet<_> = library.assets.iter().map(|item| item.id.as_str()).collect();
    let has_course = |id: &Option<String>| id.as_deref().is_none_or(|id| courses.contains(id));
    let has_tags = |ids: &[String]| ids.iter().all(|id| tags.contains(id.as_str()));
    if library
        .sections
        .iter()
        .any(|item| !courses.contains(item.course_id.as_str()))
        || library.notes.iter().any(|item| {
            !has_course(&item.course_id)
                || item
                    .section_id
                    .as_deref()
                    .is_some_and(|id| !sections.contains(id))
                || !has_tags(&item.tag_ids)
        })
        || library.attachments.iter().any(|item| {
            !notes.contains(item.note_id.as_str()) || !assets.contains(item.asset_id.as_str())
        })
        || library
            .snapshots
            .iter()
            .any(|item| !notes.contains(item.note_id.as_str()))
        || library
            .templates
            .iter()
            .any(|item| !has_course(&item.course_id) || !has_tags(&item.tag_ids))
    {
        return Err(failure("Backup contains broken entity references"));
    }
    Ok(())
}

pub(crate) fn write_archive(
    library: &Library,
    assets: &Path,
    target: &Path,
    job: &Job,
) -> DbResult<Vec<String>> {
    validate_references(library)?;
    let parent = target
        .parent()
        .ok_or_else(|| failure("backup has no parent folder"))?;
    let mut temp = NamedTempFile::new_in(parent).map_err(failure)?;
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .compression_level(Some(1));
    let mut archive = ZipWriter::new(temp.as_file_mut());
    let library_json = serde_json::to_vec(library)?;
    if library_json.len() as u64 > MAX_METADATA || library.assets.len() > MAX_ENTRIES {
        return Err(failure("Library metadata exceeds the backup limit"));
    }
    let mut manifest = Manifest {
        format: "notabene-backup".into(),
        format_version: 1,
        created_at: chrono::Utc::now().to_rfc3339(),
        app_version: library.app_version.clone(),
        schema_version: library.schema_version,
        library_path: "library.json".into(),
        library_sha256: Some(digest(&library_json)),
        assets: Vec::new(),
        missing_assets: Vec::new(),
        counts: Counts {
            courses: library.courses.len(),
            notes: library.notes.len(),
            snapshots: library.snapshots.len(),
            assets: library.assets.len(),
        },
    };
    archive
        .start_file(&manifest.library_path, options)
        .map_err(failure)?;
    archive.write_all(&library_json).map_err(failure)?;
    drop(library_json);
    let total = library
        .assets
        .iter()
        .map(|asset| u64::try_from(asset.bytes).unwrap_or(0))
        .sum::<u64>();
    let mut done = 0u64;
    job.progress("writing", 0, total);
    'asset: for asset in &library.assets {
        job.check()?;
        let relative = asset_path(&asset.id)?;
        let Ok((mut file, bytes)) = File::open(assets.join(&relative)).and_then(|file| {
            let metadata = file.metadata()?;
            if !metadata.is_file() {
                return Err(io::Error::other("asset is not a file"));
            }
            Ok((file, metadata.len()))
        }) else {
            manifest.missing_assets.push(asset.id.clone());
            continue;
        };
        let path = format!("assets/{relative}");
        // PDFs and encoded media are usually compressed already. Storing them
        // directly also avoids spending CPU compressing long recordings twice.
        let file_options = if asset.mime == "application/pdf"
            || (asset.mime.starts_with("image/") && asset.mime != "image/bmp")
            || (asset.mime.starts_with("audio/") && !asset.mime.contains("wav"))
            || asset.mime.starts_with("video/")
        {
            options
                .compression_method(CompressionMethod::Stored)
                .compression_level(None)
        } else {
            options
        };
        archive
            .start_file(
                &path,
                file_options.large_file(bytes >= 3 * 1024 * 1024 * 1024),
            )
            .map_err(failure)?;
        let mut written = 0;
        let mut buffer = [0u8; 64 * 1024];
        loop {
            job.check()?;
            match file.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    archive.write_all(&buffer[..read]).map_err(failure)?;
                    written += read as u64;
                    done += read as u64;
                    job.progress("writing", done.min(total), total);
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    // Preserve the existing missing-asset policy. A failed
                    // destination write, in contrast, invalidates the archive.
                    archive.abort_file().map_err(failure)?;
                    manifest.missing_assets.push(asset.id.clone());
                    continue 'asset;
                }
            }
        }
        if written != bytes {
            return Err(failure("Asset changed during backup"));
        }
        manifest.assets.push(Entry {
            id: asset.id.clone(),
            path,
            mime: asset.mime.clone(),
            bytes,
        });
    }
    archive
        .start_file("manifest.json", options)
        .map_err(failure)?;
    serde_json::to_writer(&mut archive, &manifest)?;
    archive.finish().map_err(failure)?;
    temp.as_file().sync_all().map_err(failure)?;

    // Reopen the file instead of trusting the inputs to ZipWriter. A failed
    // check leaves any previous backup at `target` intact.
    let mut archive = open_archive(temp.reopen().map_err(failure)?)?;
    let (read_back, _) = inspect_metadata(&mut archive)?;
    if read_back.library_sha256 != manifest.library_sha256
        || read_back.assets.len() != manifest.assets.len()
    {
        return Err(failure("Backup does not match the library"));
    }
    verify_assets(&mut archive, &read_back, job, "verifying")?;
    drop(archive);
    job.check()?;
    temp.persist(target).map_err(failure)?;
    Ok(manifest.missing_assets)
}

/// A whole-archive restore of the assets, as the restore dialog runs it after
/// its preview: the year-library benchmark's restore row.
#[cfg(test)]
pub(crate) fn restore_all_assets(path: &Path, root: &Path) -> DbResult<()> {
    let mut archive = open_archive(File::open(path).map_err(failure)?)?;
    let (_, inspection) = inspect_metadata(&mut archive)?;
    drop(archive);
    restore_assets(path, &inspection.fingerprint, root, &Job::silent())
}

fn restore_assets(path: &Path, fingerprint: &str, root: &Path, job: &Job) -> DbResult<()> {
    let mut archive = open_archive(File::open(path).map_err(failure)?)?;
    let (manifest, inspection) = inspect_metadata(&mut archive)?;
    if inspection.fingerprint != fingerprint {
        return Err(failure("Backup changed after preview"));
    }
    fs::create_dir_all(root).map_err(failure)?;
    let root = fs::canonicalize(root).map_err(failure)?;
    let total = asset_bytes(&manifest);
    let mut done = 0;
    let mut batch = RestoreBatch::default();
    for asset in &manifest.assets {
        let destination = root.join(asset_path(&asset.id)?);
        let parent = destination.parent().expect("asset directory");
        fs::create_dir_all(parent).map_err(failure)?;
        if fs::canonicalize(parent).map_err(failure)? != parent {
            return Err(failure("Invalid backup asset directory"));
        }
        let mut temp = NamedTempFile::new_in(parent).map_err(failure)?;
        verify_asset(
            &mut archive,
            asset,
            temp.as_file_mut(),
            job,
            "restoring",
            (&mut done, total),
        )?;
        batch.add(temp, destination, asset.bytes)?;
    }
    batch.publish()?;
    job.progress("restoring", total, total);
    Ok(())
}

/// Restored files that are written but do not have their names yet.
///
/// On a Mac, `sync_all` makes the drive empty its whole cache, which takes
/// milliseconds whatever the file holds: over a year of small pictures it was
/// most of a restore. One such flush covers everything handed to the drive
/// before it, so a batch shares one. The order is what keeps it safe: no file
/// takes its name, or replaces a good one, before its bytes are on the disk.
#[derive(Default)]
struct RestoreBatch {
    files: Vec<(tempfile::TempPath, PathBuf)>,
    bytes: u64,
    last: Option<File>,
}

/// A crash in the middle leaves at most this many unnamed files behind; a stop
/// leaves none.
const BATCH_FILES: usize = 128;
const BATCH_BYTES: u64 = 256 * 1024 * 1024;

impl RestoreBatch {
    fn add(&mut self, temp: NamedTempFile, destination: PathBuf, bytes: u64) -> DbResult<()> {
        let (file, path) = temp.into_parts();
        hand_to_drive(&file).map_err(failure)?;
        self.last = Some(file);
        self.files.push((path, destination));
        self.bytes += bytes;
        if self.files.len() >= BATCH_FILES || self.bytes >= BATCH_BYTES {
            self.publish()?;
        }
        Ok(())
    }

    fn publish(&mut self) -> DbResult<()> {
        let Some(last) = self.last.take() else {
            return Ok(());
        };
        last.sync_all().map_err(failure)?;
        for (path, destination) in self.files.drain(..) {
            path.persist(destination).map_err(failure)?;
        }
        self.bytes = 0;
        // The names too, before the library is made to point at them.
        last.sync_all().map_err(failure)
    }
}

/// Send a file's bytes to the drive, without waiting for its cache.
#[cfg(target_os = "macos")]
fn hand_to_drive(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: the descriptor is open for as long as `file` is borrowed.
    if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(target_os = "macos"))]
fn hand_to_drive(file: &File) -> io::Result<()> {
    file.sync_all()
}

/// Stop a running backup, inspection or restore. Unknown ids are ignored: the
/// job may have finished between the click and the call.
#[tauri::command]
pub fn backups_cancel(jobs: State<'_, BackupJobs>, job_id: String) {
    if let Some(flag) = jobs
        .0
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .get(&job_id)
    {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn backups_write(
    app: AppHandle,
    grants: State<'_, Grants>,
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    jobs: State<'_, BackupJobs>,
    destination: String,
    job_id: Option<String>,
) -> DbResult<Vec<String>> {
    let target = grants
        .writable(&app, backup_destination(&destination)?)
        .map_err(failure)?;
    let assets = access.assets_path();
    let store = store.inner().clone();
    let (job, _guard) = jobs.start(&app, job_id);
    tauri::async_runtime::spawn_blocking(move || {
        if store.is_newer()? {
            return Err(DbError::ReadOnly);
        }
        write_archive(&transfer::export_library(&store)?, &assets, &target, &job)
    })
    .await
    .map_err(failure)?
}

#[tauri::command]
pub async fn backups_inspect(
    app: AppHandle,
    grants: State<'_, Grants>,
    jobs: State<'_, BackupJobs>,
    path: String,
    job_id: Option<String>,
) -> DbResult<Inspection> {
    let path = grants
        .readable_backup(&app, backup_destination(&path)?)
        .map_err(failure)?;
    let (job, _guard) = jobs.start(&app, job_id);
    tauri::async_runtime::spawn_blocking(move || {
        let mut archive = open_archive(File::open(path).map_err(failure)?)?;
        let (manifest, inspection) = inspect_metadata(&mut archive)?;
        verify_assets(&mut archive, &manifest, &job, "checking")?;
        Ok(inspection)
    })
    .await
    .map_err(failure)?
}

#[tauri::command]
pub async fn backups_restore(
    app: AppHandle,
    grants: State<'_, Grants>,
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    jobs: State<'_, BackupJobs>,
    path: String,
    fingerprint: String,
    library: Library,
    mode: String,
    job_id: Option<String>,
) -> DbResult<String> {
    store.ensure_writable()?;
    let path = grants
        .readable_backup(&app, backup_destination(&path)?)
        .map_err(failure)?;
    let assets = access.assets_path();
    let folder = crate::db::backups_path(&app)?;
    let store = store.inner().clone();
    let (job, _guard) = jobs.start(&app, job_id);
    tauri::async_runtime::spawn_blocking(move || {
        restore_archive(
            &store,
            &assets,
            &folder,
            &path,
            &fingerprint,
            &library,
            &mode,
            &job,
        )
    })
    .await
    .map_err(failure)?
}

// The preview passes its schema-validated, migrated metadata. The archive
// must still have the exact manifest and library bytes that produced it.
fn restore_archive(
    store: &Store,
    assets: &Path,
    folder: &Path,
    path: &Path,
    fingerprint: &str,
    library: &Library,
    mode: &str,
    job: &Job,
) -> DbResult<String> {
    use notabene_store::db::transfer::{export_versioned, import_checked};
    store.ensure_writable()?;
    job.check()?;
    if !matches!(mode, "merge" | "replace") {
        return Err(failure("Invalid restore mode"));
    }
    validate_references(library)?;
    fs::create_dir_all(folder).map_err(failure)?;
    let safety = folder.join(format!(
        "{}{}.notabene-backup",
        crate::storage::SAFETY_PREFIX,
        chrono::Local::now().format("%Y-%m-%d-%H%M%S-%f")
    ));
    let (current, base) = export_versioned(store, env!("CARGO_PKG_VERSION"))?;
    write_archive(&current, assets, &safety, job)?;
    drop(current);
    // Only verified content-addressed files can remain after a stop.
    restore_assets(path, fingerprint, assets, job)?;
    import_checked(store, library, mode, Some(base), || job.check())?;
    Ok(safety.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{assets, model::Asset};
    use std::sync::{atomic::AtomicBool, Arc};

    #[test]
    fn backup_crash_matrix() {
        if let Some(dir) = std::env::var_os("NB_BACKUP_CRASH_DIR") {
            let dir = std::path::PathBuf::from(dir);
            let stop = std::env::var("NB_BACKUP_CRASH_PHASE").unwrap();
            let store = Store::open(&dir.join("empty.sqlite3"), Default::default()).unwrap();
            let mut library = transfer::export_library(&store).unwrap();
            let target = dir.join("managed.notabene-backup");
            let root = dir.join("assets");
            library.app_version = "prior".into();
            assert!(!target.exists());
            write_archive(&library, &root, &target, &Job::silent()).unwrap();
            library.app_version = "next".into();
            let bytes = b"content to check after reopening";
            let id = digest(bytes);
            let source = root.join(asset_path(&id).unwrap());
            fs::create_dir_all(source.parent().unwrap()).unwrap();
            fs::write(source, bytes).unwrap();
            library.assets.push(Asset {
                id,
                mime: "text/plain".into(),
                bytes: bytes.len() as i64,
                width: None,
                height: None,
                created_at: "2026-07-27T00:00:00.000Z".into(),
            });
            let job = Job {
                report: Box::new(move |phase, done, total| {
                    let point = match (phase, done == total) {
                        ("writing", false) => "metadata",
                        ("writing", true) => "asset",
                        ("verifying", true) => "verified",
                        _ => return,
                    };
                    if point == stop {
                        std::process::exit(74)
                    }
                }),
                ..Job::silent()
            };
            write_archive(&library, &root, &target, &job).unwrap();
            std::process::exit(75);
        }
        for phase in ["metadata", "asset", "verified", "published"] {
            let temp = tempfile::tempdir().unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "backup::tests::backup_crash_matrix"])
                .env("NB_BACKUP_CRASH_DIR", temp.path())
                .env("NB_BACKUP_CRASH_PHASE", phase)
                .status()
                .unwrap();
            let published = phase == "published";
            assert_eq!(
                status.code(),
                Some(if published { 75 } else { 74 }),
                "{phase}"
            );
            let target = temp.path().join("managed.notabene-backup");
            let mut archive = open_archive(File::open(target).unwrap()).unwrap();
            let (manifest, inspection) = inspect_metadata(&mut archive).unwrap();
            let library: Library = serde_json::from_str(&inspection.library_json).unwrap();
            assert_eq!(
                library.app_version,
                if published { "next" } else { "prior" }
            );
            assert_eq!(manifest.assets.len(), usize::from(published));
            verify_assets(&mut archive, &manifest, &Job::silent(), "checking").unwrap();
        }
    }

    fn restore_and_reopen(
        source: &Path,
        dir: &Path,
        expected: Option<(&str, i64)>,
    ) -> (Store, Library) {
        let mut archive = open_archive(File::open(source).unwrap()).unwrap();
        let (_, preview) = inspect_metadata(&mut archive).unwrap();
        let raw = notabene_core::doc::parse_json(&preview.library_json).unwrap();
        if let Some((version, schema)) = expected {
            assert_eq!(raw["appVersion"], version);
            assert_eq!(raw["schemaVersion"], schema);
        }
        let incoming: Library =
            serde_json::from_value(notabene_core::backup::migrate(raw).unwrap()).unwrap();

        let db = dir.join("library.sqlite");
        let root = dir.join("assets");
        let store = Store::open(&db, Default::default()).unwrap();
        restore_archive(
            &store,
            &root,
            &dir.join("backups"),
            source,
            &preview.fingerprint,
            &incoming,
            "replace",
            &Job::silent(),
        )
        .unwrap();
        drop(store);

        let reopened = Store::open(&db, Default::default()).unwrap();
        let restored = transfer::export_library(&reopened).unwrap();
        // Compare by identity without printing the contents of private archives.
        assert_eq!(incoming.notes.len(), restored.notes.len());
        let notes: std::collections::HashMap<_, _> =
            restored.notes.iter().map(|n| (&n.id, n)).collect();
        for note in &incoming.notes {
            let saved = notes.get(&note.id).expect("missing restored note");
            assert!(
                saved.doc == note.doc && saved.title == note.title,
                "note changed during restore"
            );
        }
        assert_eq!(incoming.attachments.len(), restored.attachments.len());
        assert_eq!(incoming.snapshots.len(), restored.snapshots.len());
        assert_eq!(incoming.tasks.len(), restored.tasks.len());
        (reopened, restored)
    }

    // Opt in with NB_BACKUP_CORPUS pointing at a directory of managed backups.
    // The originals are read-only inputs. Each database and asset tree is disposable.
    #[test]
    #[ignore = "requires NB_BACKUP_CORPUS"]
    fn restores_managed_backup_corpus() {
        let dir = std::env::var_os("NB_BACKUP_CORPUS").expect("NB_BACKUP_CORPUS");
        let mut count = 0;
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if entry.file_type().unwrap().is_file()
                && path.extension().is_some_and(|ext| ext == "notabene-backup")
            {
                let temp = tempfile::tempdir().unwrap();
                restore_and_reopen(&path, temp.path(), None);
                count += 1;
            }
        }
        assert!(count > 0, "no backup archives found");
        eprintln!("Restored {count} managed backups");
    }

    #[test]
    fn restores_anonymized_managed_backups() {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/backups/managed");
        for (version, schema) in [
            ("1.4.12", 9),
            ("1.5.0", 10),
            ("1.6.0", 11),
            ("1.7.0", 11),
            ("1.8.0", 11),
            ("1.9.0", 12),
        ] {
            let temp = tempfile::tempdir().unwrap();
            let source = fixtures.join(format!("v{version}.notabene-backup"));
            let (_, restored) = restore_and_reopen(&source, temp.path(), Some((version, schema)));
            assert!(!restored.notes.is_empty());
            assert!(!restored.snapshots.is_empty());
            assert!(!restored.attachments.is_empty());
            validate_references(&restored).unwrap();
            for asset in restored.assets {
                let path = temp
                    .path()
                    .join("assets")
                    .join(asset_path(&asset.id).unwrap());
                let bytes = fs::read(path).unwrap();
                assert_eq!(digest(&bytes), asset.id);
            }
        }
    }

    // Frozen createBackupArchive output from the tagged writers, using
    // synthetic data and a memory asset. Do not regenerate with today's writer.
    fn restore_writer_fixture(version: &str, schema: i64) -> Library {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("tests/fixtures/backups/v{version}.notabene-backup"));
        let temp = tempfile::tempdir().unwrap();
        let (reopened, restored) =
            restore_and_reopen(&source, temp.path(), Some((version, schema)));
        let root = temp.path().join("assets");
        let note = &restored.notes[0];
        assert_eq!(note.title, "Square");
        assert_eq!(note.plain_text, "Côté du carré");
        assert_eq!(note.course_id.as_ref(), Some(&restored.courses[0].id));
        if schema < 10 {
            let course = &restored.courses[0];
            assert_eq!(course.lecture_recording, "ask");
            assert!(!course.lecture_notify);
            assert!(course.meetings.is_empty());
            assert!(note.lecture_key.is_none());
        }
        assert_eq!(restored.snapshots[0].note_id, note.id);
        assert_eq!(restored.snapshots[0].title, "Draft");
        let file = &restored.attachments[0];
        assert_eq!(file.note_id, note.id);
        if schema < 11 {
            assert!(file.imported_annotation_keys.is_empty());
        }
        assert_eq!(file.asset_id, restored.assets[0].id);
        let bytes = fs::read(root.join(asset_path(&file.asset_id).unwrap())).unwrap();
        if restored.assets[0].mime == "application/pdf" {
            assert!(bytes.starts_with(b"%PDF-"));
            assert_eq!(
                crate::db::pdf_index::pending(&reopened).unwrap(),
                [(file.id.clone(), file.asset_id.clone())]
            );
        } else {
            assert_eq!(bytes, b"Synthetic attachment");
        }
        assert_eq!(digest(&bytes), file.asset_id);
        restored
    }

    #[test]
    fn restores_v080_writer_archive_after_reopening() {
        let restored = restore_writer_fixture("0.8.0", 7);
        assert!(restored.course_terms.is_empty());
    }

    #[test]
    fn restores_v110_course_vocabulary_after_reopening() {
        let restored = restore_writer_fixture("1.1.0", 8);
        assert_eq!(restored.course_terms.len(), 2);
        for (id, text, status, source) in [
            ("kept", "diagonale", "accepted", "user"),
            ("dismissed", "hypoténuse", "rejected", "ai"),
        ] {
            let term = restored.course_terms.iter().find(|t| t.id == id).unwrap();
            assert_eq!(term.course_id, restored.courses[0].id);
            assert_eq!(term.term, text);
            assert_eq!(term.status, status);
            assert_eq!(term.source, source);
        }
    }

    #[test]
    fn restores_v120_import_metadata_after_reopening() {
        let restored = restore_writer_fixture("1.2.0", 9);
        let note = &restored.notes[0];
        assert_eq!(
            note.import_key.as_deref(),
            Some("obsidian:Géométrie/Carré.md")
        );
        // Re-import must still distinguish a local edit from the original import.
        assert_eq!(note.created_at, "2026-01-01T10:00:00.000Z");
        assert_eq!(
            note.imported_at.as_deref(),
            Some("2026-02-02T11:00:00.000Z")
        );
        assert_eq!(note.updated_at, "2026-03-03T12:00:00.000Z");

        let task = &restored.tasks[0];
        assert_eq!(task.import_key.as_deref(), Some("ics:geometry@example.org"));
        let link = &restored.task_note_links[0];
        assert_eq!(link.task_id, task.id);
        assert_eq!(link.note_id, note.id);
        assert_eq!(link.origin, "manual");
    }

    #[test]
    fn restores_v150_timetable_and_lecture_settings_after_reopening() {
        let restored = restore_writer_fixture("1.5.0", 10);
        let course = &restored.courses[0];
        assert_eq!(course.lecture_recording, "always");
        assert!(course.lecture_notify);
        assert_eq!(course.meetings.len(), 1);
        let meeting = &course.meetings[0];
        assert_eq!(meeting.id, "seminar");
        assert_eq!(meeting.title.as_deref(), Some("Géométrie plane"));
        assert_eq!(meeting.weekdays, [1, 3]);
        assert_eq!((meeting.start, meeting.end), (555, 645));
        assert_eq!(meeting.location.as_deref(), Some("Room 42"));
        assert_eq!(meeting.from, "2026-09-07");
        assert_eq!(meeting.until, "2026-12-16");
        assert_eq!(meeting.skip, ["2026-11-11"]);
        assert_eq!(
            meeting.import_key.as_deref(),
            Some("ics:seminar@example.org")
        );

        let template = &restored.templates[0];
        assert_eq!(meeting.template_id.as_ref(), Some(&template.id));
        assert_eq!(template.course_id.as_ref(), Some(&course.id));
        assert_eq!(
            restored.notes[0].lecture_key.as_deref(),
            Some("seminar:2026-11-16")
        );
    }

    #[test]
    fn restores_v160_edited_and_deleted_pdf_annotations() {
        let restored = restore_writer_fixture("1.6.0", 11);
        let file = &restored.attachments[0];
        // The source PDF still has the sticky note. Retaining its key without
        // a matching annotation keeps a later import from recreating it.
        assert_eq!(
            file.imported_annotation_keys,
            [
                "Highlight:1:70,696,290,712",
                "Underline:1:70,676,310,692",
                "Text:1:400,698,422,720",
            ]
        );
        assert_eq!(file.annotations.len(), 2);
        let highlight = &file.annotations[0];
        assert_eq!(highlight.origin, "pdf");
        assert_eq!(
            highlight.external_key.as_ref(),
            Some(&file.imported_annotation_keys[0])
        );
        assert_eq!(highlight.comment, "My edited comment");
        assert_eq!(
            highlight.imported_at.as_deref(),
            Some("2026-10-10T10:00:00.000Z")
        );
        assert_eq!(highlight.updated_at, "2026-10-12T10:00:00.000Z");
        let underline = &file.annotations[1];
        assert_eq!(
            underline.external_key.as_ref(),
            Some(&file.imported_annotation_keys[1])
        );
        assert_eq!(underline.imported_at.as_ref(), Some(&underline.updated_at));
    }

    #[test]
    fn restores_v190_pdf_for_search_reindexing() {
        use crate::db::{model::NoteQuery, notes, pdf_index};
        use notabene_docparse_client::PageText;
        let temp = tempfile::tempdir().unwrap();
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/backups/v1.9.0.notabene-backup");
        let (store, restored) = restore_and_reopen(&source, temp.path(), Some(("1.9.0", 12)));
        let pending = pdf_index::pending(&store).unwrap();
        assert_eq!(pending.len(), 1);
        let (id, asset) = &pending[0];
        let query = NoteQuery {
            text: Some("rubisco".into()),
            pdf_pages: Some(true),
            sort: Some("relevance".into()),
            ..Default::default()
        };
        assert!(notes::query(&store, &query).unwrap().is_empty());
        // Schema 12 stores the PDF, not the derived page index. Simulate
        // the parser publishing the first page after the restore.
        pdf_index::publish(
            &store,
            id,
            asset,
            vec![PageText {
                page: 1,
                text: restored.attachments[0].annotations[0].text.clone(),
            }],
        )
        .unwrap();
        assert!(pdf_index::pending(&store).unwrap().is_empty());
        let hits = notes::query(&store, &query).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, restored.notes[0].id);
        assert_eq!(hits[0].pdf_hit.as_ref().unwrap().page, 1);
    }

    #[test]
    fn native_restore_requires_a_safety_copy_and_restores_legacy_archives() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(&temp.path().join("db"), Default::default()).unwrap();
        let root = temp.path().join("assets");
        let folder = temp.path().join("backups");
        let source = temp.path().join("source.notabene-backup");
        let job = Job::silent();
        let mut current = transfer::export_library(&store).unwrap();
        current.tags.push(crate::db::model::Tag {
            id: "live".into(),
            namespace: None,
            name: "Current".into(),
            color: "#9b5c2f".into(),
        });
        transfer::import_library(&store, &current, "replace").unwrap();
        for version in 1..=notabene_core::backup::SCHEMA_VERSION {
            let mut old = serde_json::to_value(&current).unwrap();
            old["schemaVersion"] = serde_json::json!(version);
            old["tags"][0]["id"] = serde_json::json!(format!("old-{version}"));
            old["tags"][0]["name"] = serde_json::json!("Previous");
            if version < 3 {
                old["tags"][0].as_object_mut().unwrap().remove("color");
            }
            if version < 6 {
                for key in ["tasks", "taskNoteLinks"] {
                    old.as_object_mut().unwrap().remove(key);
                }
            }
            if version < 8 {
                old.as_object_mut().unwrap().remove("courseTerms");
            }
            let mut writer = ZipWriter::new(File::create(&source).unwrap());
            let options = SimpleFileOptions::default();
            writer.start_file("library.json", options).unwrap();
            serde_json::to_writer(&mut writer, &old).unwrap();
            writer.start_file("manifest.json", options).unwrap();
            serde_json::to_writer(&mut writer,&serde_json::json!({
                "format":"notabene-backup","formatVersion":1,"createdAt":"2026-01-01T00:00:00Z",
                "appVersion":"test","schemaVersion":version,"libraryPath":"library.json","assets":[],
                "counts":{"courses":0,"notes":0,"assets":0,"snapshots":0}
            })).unwrap();
            writer.finish().unwrap();
            let inspect = |path: &Path| {
                inspect_metadata(&mut open_archive(File::open(path).unwrap()).unwrap())
                    .unwrap()
                    .1
            };
            let preview = inspect(&source);
            let migrated = notabene_core::backup::migrate(
                serde_json::from_str(&preview.library_json).unwrap(),
            )
            .unwrap();
            let incoming: Library = serde_json::from_value(migrated).unwrap();
            let restore = |dir: &Path, key: &str, mode: &str| {
                restore_archive(&store, &root, dir, &source, key, &incoming, mode, &job)
            };
            if version == 1 {
                assert!(restore(&source, &preview.fingerprint, "replace").is_err());
                assert!(restore(&folder, "changed", "replace").is_err());
                assert_eq!(transfer::export_library(&store).unwrap().tags[0].id, "live");
            }
            let mode = if version == 1 { "merge" } else { "replace" };
            let prior = transfer::export_library(&store).unwrap();
            let safety = restore(&folder, &preview.fingerprint, mode).unwrap();
            let saved: Library =
                serde_json::from_str(&inspect(Path::new(&safety)).library_json).unwrap();
            assert_eq!(
                serde_json::to_value(saved.tags).unwrap(),
                serde_json::to_value(prior.tags).unwrap()
            );
            let after = transfer::export_library(&store).unwrap();
            assert_eq!(after.tags.len(), if version == 1 { 2 } else { 1 });
            assert!(after
                .tags
                .iter()
                .any(|tag| tag.id == format!("old-{version}") && tag.color == "#9b5c2f"));
        }
    }

    #[test]
    fn restored_files_are_named_in_batches_and_never_before_a_bad_one() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(
            &temp.path().join("library.sqlite"),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let root = temp.path().join("assets");
        let count = BATCH_FILES + 3;
        for index in 0..count {
            let content = format!("asset {index}");
            let id = digest(content.as_bytes());
            let path = root.join(asset_path(&id).unwrap());
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, &content).unwrap();
            let asset = Asset {
                id,
                mime: "application/pdf".into(),
                bytes: content.len() as i64,
                width: None,
                height: None,
                created_at: "2026-11-30T00:00:00Z".into(),
            };
            assets::upsert_asset(&store, &asset).unwrap();
        }
        let archive = temp.path().join("archive.notabene-backup");
        let library = transfer::export_library(&store).unwrap();
        write_archive(&library, &root, &archive, &Job::silent()).unwrap();
        let files = |root: &Path| -> Vec<String> {
            fs::read_dir(root)
                .unwrap()
                .flat_map(|folder| fs::read_dir(folder.unwrap().path()).unwrap())
                .map(|file| file.unwrap().file_name().into_string().unwrap())
                .collect()
        };

        let restored = temp.path().join("restored");
        restore_all_assets(&archive, &restored).unwrap();
        assert_eq!(files(&restored).len(), count);
        for name in files(&restored) {
            let bytes = fs::read(restored.join(asset_path(&name).unwrap())).unwrap();
            assert_eq!(digest(&bytes), name);
        }

        // Damage the last asset, which is stored as it is. The batch before it
        // stands, and nothing unnamed or unverified is left behind.
        let last = &library.assets.last().unwrap().id;
        let content = fs::read(root.join(asset_path(last).unwrap())).unwrap();
        let mut bytes = fs::read(&archive).unwrap();
        let at = bytes
            .windows(content.len())
            .rposition(|window| window == content)
            .unwrap();
        bytes[at] ^= 1;
        fs::write(&archive, bytes).unwrap();
        let partial = temp.path().join("partial");
        assert!(restore_all_assets(&archive, &partial).is_err());
        let left = files(&partial);
        assert_eq!(left.len(), BATCH_FILES);
        assert!(left.iter().all(|name| name.len() == 64 && name != last));
    }

    #[test]
    fn verified_archive_round_trips_and_failed_replacement_preserves_it() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(
            &temp.path().join("library.sqlite"),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let root = temp.path().join("assets");
        let content = b"The source document";
        let id = digest(content);
        let missing = digest(b"missing asset");
        for asset_id in [&id, &missing] {
            assets::upsert_asset(
                &store,
                &Asset {
                    id: asset_id.clone(),
                    mime: "text/plain".into(),
                    bytes: content.len() as i64,
                    width: None,
                    height: None,
                    created_at: "2026-11-30T00:00:00Z".into(),
                },
            )
            .unwrap();
        }
        let original = root.join(asset_path(&id).unwrap());
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        fs::write(&original, content).unwrap();
        let target = temp.path().join("archive.notabene-backup");
        let library = transfer::export_library(&store).unwrap();
        assert_eq!(
            write_archive(&library, &root, &target, &Job::silent()).unwrap(),
            vec![missing]
        );
        let valid_archive = fs::read(&target).unwrap();
        let mut archive = open_archive(File::open(&target).unwrap()).unwrap();
        let (manifest, inspection) = inspect_metadata(&mut archive).unwrap();
        assert_eq!(manifest.format_version, 1);
        assert_eq!(manifest.counts.assets, 2);
        assert_eq!(manifest.assets.len(), 1);
        verify_assets(&mut archive, &manifest, &Job::silent(), "checking").unwrap();
        let restored = temp.path().join("restored");
        assert!(
            restore_assets(&target, "different fingerprint", &restored, &Job::silent()).is_err()
        );
        assert!(!restored.exists());
        restore_assets(&target, &inspection.fingerprint, &restored, &Job::silent()).unwrap();
        assert_eq!(
            fs::read(restored.join(asset_path(&id).unwrap())).unwrap(),
            content
        );
        fs::write(&original, vec![0; content.len()]).unwrap();
        assert!(write_archive(&library, &root, &target, &Job::silent()).is_err());
        assert_eq!(fs::read(&target).unwrap(), valid_archive);

        // A stopped backup leaves the previous archive where it was, and no
        // temporary file beside it.
        fs::write(&original, content).unwrap();
        let reports = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&reports);
        let job = Job {
            cancel: Arc::new(AtomicBool::new(true)),
            report: Box::new(move |phase, done, total| {
                seen.lock().unwrap().push((phase, done, total))
            }),
            last: Mutex::new(None),
        };
        let error = write_archive(&library, &root, &target, &job).unwrap_err();
        assert!(error.to_string().contains(CANCELLED));
        assert_eq!(fs::read(&target).unwrap(), valid_archive);
        assert!(!fs::read_dir(temp.path()).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".tmp")));

        // And a finished one reports each phase to its end.
        let reports = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&reports);
        let job = Job {
            cancel: Arc::new(AtomicBool::new(false)),
            report: Box::new(move |phase, done, total| {
                seen.lock().unwrap().push((phase, done, total))
            }),
            last: Mutex::new(None),
        };
        write_archive(&library, &root, &target, &job).unwrap();
        let reports = reports.lock().unwrap();
        assert_eq!(
            reports.first(),
            Some(&("writing", 0, 2 * content.len() as u64))
        );
        assert_eq!(
            reports.last(),
            Some(&("verifying", content.len() as u64, content.len() as u64))
        );
    }

    #[test]
    fn reads_legacy_manifest_without_newer_optional_fields() {
        let temp = tempfile::tempfile().unwrap();
        let mut writer = ZipWriter::new(temp);
        let options = SimpleFileOptions::default();
        writer.start_file("library.json", options).unwrap();
        writer.write_all(br#"{"schemaVersion":9}"#).unwrap();
        writer.start_file("manifest.json", options).unwrap();
        writer
            .write_all(
                br#"{
            "format": "notabene-backup", "formatVersion": 1, "createdAt": "2026-01-01T00:00:00Z",
            "appVersion": "1.4.0", "schemaVersion": 9, "libraryPath": "library.json", "assets": [],
            "counts": {"courses": 0, "notes": 0, "assets": 0, "snapshots": 0}
        }"#,
            )
            .unwrap();
        let mut archive = open_archive(writer.finish().unwrap()).unwrap();
        let (manifest, inspection) = inspect_metadata(&mut archive).unwrap();
        assert!(manifest.library_sha256.is_none());
        assert!(manifest.missing_assets.is_empty());
        assert_eq!(inspection.library_json, r#"{"schemaVersion":9}"#);
    }
}
