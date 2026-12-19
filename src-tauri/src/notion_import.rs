//! Reading a Notion workspace export: a zip of Markdown pages and pictures.
//!
//! The webview used to read the whole zip (up to 512 MB) into memory and
//! unzip every entry there, pictures included (up to 1 GB), before the
//! preview could say anything. Here the archive stays on disk: opening it
//! reads the central directory and the Markdown pages, and a picture is read
//! when the import stores it, one at a time, as raw bytes.
//!
//! The boundary is `folder_import.rs`'s:
//!
//! - **Only a file the student picked.** The path must be one the open panel
//!   returned this session (`Grants::readable_picked`). Entry names are only
//!   ever keys into the archive; nothing is written under one, so a `../` in a
//!   name reaches nothing.
//! - **Bounded as the webview reader was.** The archive's size, the entries'
//!   declared expansion (one budget shared with nested parts), the number of
//!   visible entries, and every read against what its entry declared.
//! - **Nested parts on disk, not in memory.** Notion splits a large export
//!   into `Part-1.zip`… inside the outer archive. Each is copied, bounded, into
//!   `notion-import/` under app data, which `init` sweeps at launch.
//!
//! One archive is open at a time: opening another, or `notion_close`, releases
//! the last one and its parts.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use zip::ZipArchive;

use crate::grants::Grants;

/// A zip larger than this is not a notes export anyone wants in one go.
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
/// What the entries may declare they expand to, together, parts included.
const MAX_EXPANDED_BYTES: u64 = 1024 * 1024 * 1024;
/// Visible entries: pages, pictures and everything skipped.
const MAX_ENTRIES: usize = 20_000;
/// Every entry the central directory lists, hidden ones included — the bound
/// on reading the directory itself.
const MAX_RAW_ENTRIES: usize = 200_000;
/// A picture larger than this is not an illustration.
const MAX_READ_BYTES: u64 = 64 * 1024 * 1024;

const TEMP_DIR: &str = "notion-import";

#[derive(Default)]
pub struct NotionArchives(Mutex<Option<OpenArchive>>);

#[derive(Debug)]
struct OpenArchive {
    /// The zips entries are read from: the picked file, or its parts.
    sources: Vec<PathBuf>,
    /// Visible entry path → which source, its index there, its declared size.
    entries: HashMap<String, Location>,
    /// Where the parts were copied, removed on release.
    parts: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug)]
struct Location {
    source: usize,
    index: usize,
    size: u64,
}

impl Drop for OpenArchive {
    fn drop(&mut self) {
        if let Some(dir) = &self.parts {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NotionPage {
    path: String,
    text: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotionManifest {
    /// Every visible entry, in the archive's order.
    paths: Vec<String>,
    /// The Markdown pages, decoded, without a byte-order mark.
    pages: Vec<NotionPage>,
}

fn too_large(detail: &str) -> String {
    format!("too_large:{detail}")
}

fn not_zip(error: impl std::fmt::Display) -> String {
    format!("not_zip:{error}")
}

/// What the webview reader called visible: not a folder, nothing hidden, no
/// macOS resource forks.
fn visible(path: &str) -> bool {
    !path.ends_with('/')
        && !path
            .split('/')
            .any(|part| part.starts_with('.') || part == "__MACOSX")
}

fn extension(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rfind('.') {
        Some(dot) if dot > 0 => name[dot + 1..].to_lowercase(),
        _ => String::new(),
    }
}

fn is_markdown(path: &str) -> bool {
    matches!(extension(path).as_str(), "md" | "markdown")
}

/// The central directory: every entry's name and declared size, refusing a
/// total past `budget`.
fn directory(
    archive: &mut ZipArchive<File>,
    budget: u64,
) -> Result<(Vec<(String, u64)>, u64), String> {
    if archive.len() > MAX_RAW_ENTRIES {
        return Err(too_large("too many entries"));
    }
    let mut listed = Vec::with_capacity(archive.len());
    let mut total: u64 = 0;
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(not_zip)?;
        total = total.saturating_add(entry.size());
        if total > budget {
            return Err(too_large("archive expands past its limit"));
        }
        let name = entry.name().map_err(not_zip)?.into_owned();
        listed.push((name, entry.size()));
    }
    Ok((listed, total))
}

fn open_zip(path: &Path) -> Result<ZipArchive<File>, String> {
    let file = File::open(path).map_err(|error| format!("io:{error}"))?;
    ZipArchive::new(file).map_err(not_zip)
}

/// An entry's bytes, never more than it declared: a header that understates
/// its size is caught here rather than trusted.
fn read_entry(archive: &mut ZipArchive<File>, location: Location) -> Result<Vec<u8>, String> {
    let entry = archive.by_index(location.index).map_err(not_zip)?;
    let mut bytes = Vec::with_capacity(location.size.min(MAX_READ_BYTES) as usize);
    entry
        .take(location.size + 1)
        .read_to_end(&mut bytes)
        .map_err(not_zip)?;
    if bytes.len() as u64 != location.size {
        return Err(not_zip("an entry is not the size it declared"));
    }
    Ok(bytes)
}

fn open(path: &Path, parts_dir: &Path) -> Result<(OpenArchive, NotionManifest), String> {
    let size = fs::metadata(path)
        .map_err(|error| format!("io:{error}"))?
        .len();
    if size > MAX_ARCHIVE_BYTES {
        return Err(too_large("archive"));
    }
    let mut outer = open_zip(path)?;
    let (listed, outer_total) = directory(&mut outer, MAX_EXPANDED_BYTES)?;

    let mut archive = OpenArchive {
        sources: vec![path.to_path_buf()],
        entries: HashMap::new(),
        parts: None,
    };
    // Insertion order, with a later duplicate replacing an earlier one in
    // place — the webview reader's `Object.assign` over part after part.
    let mut order: Vec<String> = Vec::new();
    let place = |archive: &mut OpenArchive, order: &mut Vec<String>, name: String, location| {
        if archive.entries.insert(name.clone(), location).is_none() {
            order.push(name);
        }
    };

    let shown: Vec<usize> = (0..listed.len())
        .filter(|&i| visible(&listed[i].0))
        .collect();
    let nested = !shown.is_empty() && shown.iter().all(|&i| extension(&listed[i].0) == "zip");
    if nested {
        // One level of `Part-N.zip`, every part drawing on what the outer
        // archive left of the one budget.
        fs::create_dir_all(parts_dir).map_err(|error| format!("io:{error}"))?;
        archive.parts = Some(parts_dir.to_path_buf());
        let mut remaining = MAX_EXPANDED_BYTES - outer_total;
        for (number, &index) in shown.iter().enumerate() {
            if remaining == 0 {
                return Err(too_large("archive expands past its limit"));
            }
            let target = parts_dir.join(format!("part-{number}.zip"));
            let mut entry = outer.by_index(index).map_err(not_zip)?;
            let mut file = File::create(&target).map_err(|error| format!("io:{error}"))?;
            let copied = io::copy(&mut (&mut entry).take(MAX_ARCHIVE_BYTES + 1), &mut file)
                .map_err(not_zip)?;
            if copied > MAX_ARCHIVE_BYTES {
                return Err(too_large("archive"));
            }
            drop(file);
            let mut part = open_zip(&target)?;
            let (part_listed, part_total) = directory(&mut part, remaining)?;
            remaining -= part_total;
            let source = archive.sources.len();
            archive.sources.push(target);
            for (index, (name, size)) in part_listed.into_iter().enumerate() {
                place(
                    &mut archive,
                    &mut order,
                    name,
                    Location {
                        source,
                        index,
                        size,
                    },
                );
            }
        }
    } else {
        for (index, (name, size)) in listed.into_iter().enumerate() {
            place(
                &mut archive,
                &mut order,
                name,
                Location {
                    source: 0,
                    index,
                    size,
                },
            );
        }
    }

    let paths: Vec<String> = order.into_iter().filter(|name| visible(name)).collect();
    if paths.len() > MAX_ENTRIES {
        return Err(too_large("too many entries"));
    }

    let mut readers: Vec<Option<ZipArchive<File>>> = archive.sources.iter().map(|_| None).collect();
    readers[0] = Some(outer);
    let mut pages = Vec::new();
    for path in paths.iter().filter(|path| is_markdown(path)) {
        let location = archive.entries[path];
        let reader = match &mut readers[location.source] {
            Some(reader) => reader,
            slot => slot.insert(open_zip(&archive.sources[location.source])?),
        };
        let bytes = read_entry(reader, location)?;
        let text = String::from_utf8_lossy(&bytes);
        let text = text.strip_prefix('\u{FEFF}').unwrap_or(&text).to_owned();
        pages.push(NotionPage {
            path: path.clone(),
            text,
        });
    }
    Ok((archive, NotionManifest { paths, pages }))
}

impl OpenArchive {
    /// Where a visible entry is, and the zip it is in.
    fn locate(&self, path: &str) -> Result<(PathBuf, Location), String> {
        let location = *self
            .entries
            .get(path)
            .filter(|_| visible(path))
            .ok_or_else(|| "not_found:no such entry in the export".to_string())?;
        Ok((self.sources[location.source].clone(), location))
    }
}

fn read(source: &Path, location: Location) -> Result<Vec<u8>, String> {
    if location.size > MAX_READ_BYTES {
        return Err(too_large("entry"));
    }
    read_entry(&mut open_zip(source)?, location)
}

fn temp_dir(app: &AppHandle) -> Result<PathBuf, String> {
    crate::db::data_dir(app)
        .map(|dir| dir.join(TEMP_DIR))
        .map_err(|error| error.to_string())
}

/// Register state and sweep the parts an earlier run left behind.
pub fn init(app: &AppHandle) {
    if let Ok(dir) = temp_dir(app) {
        let _ = fs::remove_dir_all(dir);
    }
    app.manage(NotionArchives::default());
}

#[tauri::command]
pub async fn notion_open(
    app: AppHandle,
    grants: State<'_, Grants>,
    archives: State<'_, NotionArchives>,
    path: String,
) -> Result<NotionManifest, String> {
    let path = grants
        .readable_picked(Path::new(&path))
        .map_err(|_| "not_picked:only an export chosen in the panel can be read".to_string())?;
    // Release the last export first: its parts are gone before new ones land.
    archives.0.lock().map_err(|_| "io:poisoned")?.take();
    let parts = temp_dir(&app)?.join(format!("{:016x}", rand::random::<u64>()));
    let (archive, manifest) = tauri::async_runtime::spawn_blocking(move || {
        let opened = open(&path, &parts);
        if opened.is_err() {
            let _ = fs::remove_dir_all(&parts);
        }
        opened
    })
    .await
    .map_err(|error| format!("io:{error}"))??;
    *archives.0.lock().map_err(|_| "io:poisoned")? = Some(archive);
    Ok(manifest)
}

/// One entry of the open export, as raw bytes.
#[tauri::command]
pub async fn notion_read(
    archives: State<'_, NotionArchives>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    // The read itself does not hold the lock.
    let (source, location) = archives
        .0
        .lock()
        .map_err(|_| "io:poisoned")?
        .as_ref()
        .ok_or_else(|| "not_found:no export is open".to_string())?
        .locate(&path)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || read(&source, location))
        .await
        .map_err(|error| format!("io:{error}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn notion_close(archives: State<'_, NotionArchives>) -> Result<(), String> {
    archives.0.lock().map_err(|_| "io:poisoned")?.take();
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};

    use zip::write::SimpleFileOptions;

    use super::*;

    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn temp() -> TempDir {
        let dir = std::env::temp_dir().join(format!(
            "notabene-notion-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            if name.ends_with('/') {
                writer
                    .add_directory(*name, SimpleFileOptions::default())
                    .unwrap();
            } else {
                writer
                    .start_file(*name, SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(bytes).unwrap();
            }
        }
        writer.finish().unwrap().into_inner()
    }

    fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn lists_visible_entries_and_reads_pages_without_their_bom() {
        let dir = temp();
        let zip = write(
            &dir.0,
            "export.zip",
            &zip_bytes(&[
                ("Export/", b""),
                (
                    "Export/Week 4 0123456789abcdef0123456789abcdef.md",
                    b"\xEF\xBB\xBF# Week 4\n",
                ),
                ("Export/Week 4/diagram.png", b"\x89PNG"),
                ("Export/.DS_Store", b"x"),
                ("__MACOSX/Export/._diagram.png", b"x"),
            ]),
        );
        let (archive, manifest) = open(&zip, &dir.0.join("parts")).unwrap();
        assert_eq!(
            manifest.paths,
            [
                "Export/Week 4 0123456789abcdef0123456789abcdef.md",
                "Export/Week 4/diagram.png"
            ]
        );
        assert_eq!(manifest.pages[0].text, "# Week 4\n");
        let (source, location) = archive.locate("Export/Week 4/diagram.png").unwrap();
        assert_eq!(read(&source, location).unwrap(), b"\x89PNG");
        assert!(archive.locate("Export/.DS_Store").is_err());
        assert!(archive.parts.is_none());
    }

    #[test]
    fn unpacks_one_level_of_parts_and_releases_them() {
        let dir = temp();
        let one = zip_bytes(&[("A.md", b"one"), ("shared.png", b"first")]);
        let two = zip_bytes(&[("B.md", b"two"), ("shared.png", b"second")]);
        let zip = write(
            &dir.0,
            "export.zip",
            &zip_bytes(&[("Part-1.zip", &one), ("Part-2.zip", &two)]),
        );
        let parts = dir.0.join("parts");
        let (archive, manifest) = open(&zip, &parts).unwrap();
        assert_eq!(manifest.paths, ["A.md", "shared.png", "B.md"]);
        assert_eq!(
            manifest.pages,
            [
                NotionPage {
                    path: "A.md".into(),
                    text: "one".into()
                },
                NotionPage {
                    path: "B.md".into(),
                    text: "two".into()
                },
            ]
        );
        // The later part wins, as Object.assign let it.
        let (source, location) = archive.locate("shared.png").unwrap();
        assert_eq!(read(&source, location).unwrap(), b"second");
        assert!(parts.exists());
        drop(archive);
        assert!(!parts.exists());
    }

    #[test]
    fn refuses_what_is_not_a_zip() {
        let dir = temp();
        let path = write(&dir.0, "export.zip", b"not a zip at all");
        assert!(open(&path, &dir.0.join("parts"))
            .unwrap_err()
            .starts_with("not_zip:"));
    }

    #[test]
    fn refuses_an_archive_declaring_more_than_the_budget() {
        let dir = temp();
        let mut bytes = zip_bytes(&[("A.md", b"abc")]);
        // Rewrite the central directory's uncompressed size to 2 GB: the
        // header lies, and the declaration alone must be refused.
        let central = bytes
            .windows(4)
            .rposition(|w| w == [0x50, 0x4b, 0x01, 0x02])
            .unwrap();
        bytes[central + 24..central + 28].copy_from_slice(&0x8000_0000u32.to_le_bytes());
        let path = write(&dir.0, "export.zip", &bytes);
        assert!(open(&path, &dir.0.join("parts"))
            .unwrap_err()
            .starts_with("too_large:"));
    }
}
