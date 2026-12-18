//! Prepare an export from the library, then write it to an approved destination.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

use notabene_core::export::{
    self, anki, AssetStore, ExportCourse, ExportFile, ExportNote, ExportNoteInput, ExportOptions,
    ExportTag, FileContents, Format,
};
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, State};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use crate::{
    commands::sharded_asset_path,
    db::{assets, location::LibraryAccess, notes, organization, DbError, DbResult, Store},
    grants::Grants,
};

const CANCELLED: &str = "EXPORT_CANCELLED";
const CONFLICT: &str = "EXPORT_SELECTION_CHANGED";

fn failure(error: impl std::fmt::Display) -> DbError {
    DbError::Other(error.to_string())
}

#[derive(Default)]
pub struct ExportJobs(Mutex<HashMap<String, Arc<AtomicBool>>>);

struct ExportJob<'a> {
    jobs: &'a ExportJobs,
    id: String,
    cancelled: Arc<AtomicBool>,
}

impl ExportJobs {
    fn start(&self, id: String) -> DbResult<ExportJob<'_>> {
        let mut jobs = self.0.lock().map_err(failure)?;
        if id.is_empty() || id.len() > 64 || jobs.contains_key(&id) {
            return Err(failure("Invalid export job id"));
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        jobs.insert(id.clone(), Arc::clone(&cancelled));
        Ok(ExportJob {
            jobs: self,
            id,
            cancelled,
        })
    }
}

impl Drop for ExportJob<'_> {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.0.lock() {
            jobs.remove(&self.id);
        }
    }
}

#[tauri::command]
pub fn export_cancel(jobs: State<'_, ExportJobs>, job_id: String) -> DbResult<()> {
    if let Some(cancelled) = jobs.0.lock().map_err(failure)?.get(&job_id) {
        cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

fn check_cancelled(cancelled: Option<&AtomicBool>) -> DbResult<()> {
    if cancelled.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        return Err(failure(CANCELLED));
    }
    Ok(())
}

pub(crate) fn write_atomically(
    target: &Path,
    cancelled: Option<&AtomicBool>,
    write: impl FnOnce(&mut File) -> DbResult<()>,
) -> DbResult<()> {
    check_cancelled(cancelled)?;
    let parent = target
        .parent()
        .ok_or_else(|| failure("Export has no parent folder"))?;
    let mut temporary = NamedTempFile::new_in(parent).map_err(failure)?;
    write(temporary.as_file_mut())?;
    check_cancelled(cancelled)?;
    temporary.persist(target).map_err(failure)?;
    Ok(())
}

#[derive(Default)]
struct DiskAssets(HashMap<String, (String, PathBuf)>);

impl DiskAssets {
    fn load(store: &Store, root: &Path, notes: &[ExportNote]) -> DbResult<Self> {
        let mut files = HashMap::new();
        for id in export::image_asset_ids(notes.iter().map(|note| &note.doc)) {
            if let Some(asset) = assets::stat(store, &id)? {
                let path = sharded_asset_path(root, &id)?;
                // Match the MIME normalization of the Blob previously returned by assets.get.
                let mime = if asset.mime.bytes().all(|byte| (0x20..=0x7e).contains(&byte)) {
                    asset.mime.to_ascii_lowercase()
                } else {
                    String::new()
                };
                files.insert(id, (mime, path));
            }
        }
        Ok(Self(files))
    }

    fn path(&self, id: &str) -> Result<&Path, String> {
        self.0
            .get(id)
            .map(|(_, path)| path.as_path())
            .ok_or_else(|| format!("Asset {id} is missing"))
    }
}

impl AssetStore for DiskAssets {
    fn mime(&self, id: &str) -> Option<String> {
        self.0.get(id).map(|(mime, _)| mime.clone())
    }

    fn read(&self, id: &str) -> Result<Vec<u8>, String> {
        fs::read(self.path(id)?).map_err(|error| error.to_string())
    }
}

struct Selection {
    notes: Vec<ExportNote>,
    courses: Vec<ExportCourse>,
    tags: Vec<ExportTag>,
    assets: DiskAssets,
}

impl Selection {
    fn load(store: &Store, root: &Path, note_ids: &[String], format: Format) -> DbResult<Self> {
        let mut seen = HashSet::new();
        let mut selected = Vec::new();
        for id in note_ids {
            if !seen.insert(id) {
                continue;
            }
            if let Some(note) = notes::get(store, id)? {
                selected.push(
                    ExportNoteInput {
                        id: note.id,
                        title: note.title,
                        course_id: note.course_id,
                        tag_ids: note.tag_ids,
                        created_at: note.created_at,
                        updated_at: note.updated_at,
                        doc: note.doc,
                    }
                    .into_note()
                    .map_err(failure)?,
                );
            }
        }
        let courses = organization::list_courses(store)?
            .into_iter()
            .map(|course| ExportCourse {
                id: course.id,
                name: course.name,
            })
            .collect();
        let tags = if format == Format::Markdown {
            organization::list_tags(store)?
                .into_iter()
                .map(|tag| ExportTag {
                    id: tag.id,
                    namespace: tag.namespace,
                    name: tag.name,
                })
                .collect()
        } else {
            Vec::new()
        };
        let assets = DiskAssets::load(store, root, &selected)?;
        Ok(Self {
            notes: selected,
            courses,
            tags,
            assets,
        })
    }

    fn versions(&self) -> Vec<NoteVersion> {
        self.notes
            .iter()
            .map(|note| NoteVersion {
                id: note.id.clone(),
                updated_at: note.updated_at.clone(),
            })
            .collect()
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteRequest {
    note_ids: Vec<String>,
    options: ExportOptions,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteVersion {
    id: String,
    updated_at: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Default, Serialize)]
pub(crate) struct MathExpressions {
    inline: BTreeSet<String>,
    display: BTreeSet<String>,
}

impl MathExpressions {
    fn collect(notes: &[ExportNote]) -> Self {
        fn walk(expressions: &mut MathExpressions, nodes: &[notabene_core::doc::DocNode]) {
            for node in nodes {
                let into = match node.kind.as_str() {
                    "math" => Some(&mut expressions.inline),
                    "mathBlock" => Some(&mut expressions.display),
                    _ => None,
                };
                if let Some(into) = into {
                    let latex = node.attrs.as_ref().and_then(|attrs| attrs.get("latex"));
                    into.insert(notabene_core::js::string_or(latex, ""));
                }
                walk(expressions, node.content.as_deref().unwrap_or_default());
            }
        }
        let mut expressions = Self::default();
        for note in notes {
            walk(&mut expressions, &note.doc.content);
        }
        expressions
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPreview {
    name: String,
    versions: Vec<NoteVersion>,
    math: Option<MathExpressions>,
}

#[tauri::command]
pub async fn export_preview(
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    request: NoteRequest,
) -> DbResult<Option<ExportPreview>> {
    let store = store.inner().clone();
    let root = access.assets_path();
    tauri::async_runtime::spawn_blocking(move || {
        let selection = Selection::load(&store, &root, &request.note_ids, request.options.format)?;
        if selection.notes.is_empty() {
            return Ok(None);
        }
        let name = export::planned_name(
            &request.options,
            &selection.notes,
            &selection.courses,
            &selection.assets,
        );
        let math = (request.options.format == Format::Html)
            .then(|| MathExpressions::collect(&selection.notes));
        Ok(Some(ExportPreview {
            name,
            versions: selection.versions(),
            math,
        }))
    })
    .await
    .map_err(failure)?
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize)]
pub(crate) struct ExpectedExport {
    name: String,
    versions: Vec<NoteVersion>,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteRequest {
    selection: NoteRequest,
    expected: ExpectedExport,
    destination: String,
    job_id: Option<String>,
}

fn copy_contents(
    contents: &FileContents,
    assets: &DiskAssets,
    target: &mut impl Write,
) -> DbResult<()> {
    match contents {
        FileContents::Bytes(bytes) => target.write_all(bytes).map_err(failure),
        FileContents::Asset(id) => {
            let mut file = File::open(assets.path(id).map_err(failure)?).map_err(failure)?;
            io::copy(&mut file, target).map_err(failure)?;
            Ok(())
        }
    }
}

fn write_files(
    target: &Path,
    files: &[ExportFile],
    assets: &DiskAssets,
    cancelled: Option<&AtomicBool>,
) -> DbResult<()> {
    write_atomically(target, cancelled, |target| match files {
        [] => Err(failure("Nothing to export")),
        [only] => copy_contents(&only.contents, assets, target),
        _ => {
            let mut archive = ZipWriter::new(target);
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for file in files {
                check_cancelled(cancelled)?;
                let size = match &file.contents {
                    FileContents::Bytes(bytes) => bytes.len() as u64,
                    FileContents::Asset(id) => fs::metadata(assets.path(id).map_err(failure)?)
                        .map_err(failure)?
                        .len(),
                };
                // Leave room for deflate overhead on unusually large entries.
                archive
                    .start_file(
                        &file.path,
                        options.large_file(size >= 3 * 1024 * 1024 * 1024),
                    )
                    .map_err(failure)?;
                copy_contents(&file.contents, assets, &mut archive)?;
            }
            archive.finish().map_err(failure)?;
            Ok(())
        }
    })
}

fn render_and_write(
    target: &Path,
    selection: Selection,
    mut options: ExportOptions,
    expected: ExpectedExport,
    cancelled: Option<&AtomicBool>,
) -> DbResult<()> {
    check_cancelled(cancelled)?;
    // The save panel can stay open while MCP edits a note. In particular,
    // the MathML collected before the panel belongs to that earlier version.
    if selection.versions() != expected.versions {
        return Err(failure(CONFLICT));
    }
    if options.format == Format::Docx {
        options.now = Some(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    }
    let files = export::export_notes(
        &options,
        &selection.notes,
        &selection.courses,
        &selection.tags,
        &selection.assets,
    )
    .map_err(failure)?
    .into_vec();
    if export::suggested_name(&files, &selection.notes) != expected.name {
        return Err(failure(CONFLICT));
    }
    write_files(target, &files, &selection.assets, cancelled)
}

pub(crate) enum AgentExport {
    Written,
    Empty,
    Math,
}

pub(crate) fn export_for_agent(
    store: &Store,
    root: &Path,
    ids: &[String],
    options: ExportOptions,
    target: &Path,
) -> DbResult<AgentExport> {
    let selection = Selection::load(store, root, ids, options.format)?;
    if selection.notes.is_empty() {
        return Ok(AgentExport::Empty);
    }
    if options.format == Format::Html {
        let math = MathExpressions::collect(&selection.notes);
        if !math.inline.is_empty() || !math.display.is_empty() {
            return Ok(AgentExport::Math);
        }
    }
    let expected = ExpectedExport {
        name: export::planned_name(
            &options,
            &selection.notes,
            &selection.courses,
            &selection.assets,
        ),
        versions: selection.versions(),
    };
    render_and_write(target, selection, options, expected, None)?;
    Ok(AgentExport::Written)
}

#[tauri::command]
pub async fn export_write_notes(
    app: AppHandle,
    grants: State<'_, Grants>,
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    jobs: State<'_, ExportJobs>,
    request: WriteRequest,
    registered: Channel<()>,
) -> DbResult<String> {
    let WriteRequest {
        selection: request,
        expected,
        destination,
        job_id,
    } = request;
    let target = grants
        .writable(&app, Path::new(&destination))
        .map_err(failure)?;
    let job = job_id.map(|id| jobs.start(id)).transpose()?;
    if job.is_some() {
        registered.send(()).map_err(failure)?;
    }
    let cancelled = job.as_ref().map(|job| Arc::clone(&job.cancelled));
    let store = store.inner().clone();
    let root = access.assets_path();
    tauri::async_runtime::spawn_blocking(move || {
        let selection = Selection::load(&store, &root, &request.note_ids, request.options.format)?;
        render_and_write(
            &target,
            selection,
            request.options,
            expected,
            cancelled.as_deref(),
        )
    })
    .await
    .map_err(failure)??;
    Ok(destination)
}

#[tauri::command]
pub async fn export_write_anki(
    app: AppHandle,
    grants: State<'_, Grants>,
    deck: anki::Deck,
    options: anki::AnkiOptions,
    destination: String,
) -> DbResult<String> {
    let target = grants
        .writable(&app, Path::new(&destination))
        .map_err(failure)?;
    tauri::async_runtime::spawn_blocking(move || {
        let text = anki::deck_to_anki_tsv(&deck, &options);
        write_atomically(&target, None, |target| {
            target.write_all(text.as_bytes()).map_err(failure)
        })
    })
    .await
    .map_err(failure)??;
    Ok(destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{commands::put_asset_bytes, db::model::Note};
    use serde_json::{json, Value};
    use std::io::Read;
    use zip::ZipArchive;

    fn fixture_note(content: Value) -> Note {
        serde_json::from_value(json!({
            "id": "lecture",
            "title": "Lecture",
            "doc": {"type": "doc", "content": content},
            "plainText": "",
            "tagIds": [],
            "pinned": false,
            "archived": false,
            "createdAt": "2026-09-01T08:00:00.000Z",
            "updatedAt": "2026-09-01T08:00:00.000Z",
            "order": 0
        }))
        .unwrap()
    }

    fn expected(selection: &Selection, options: &ExportOptions) -> ExpectedExport {
        ExpectedExport {
            name: export::planned_name(
                options,
                &selection.notes,
                &selection.courses,
                &selection.assets,
            ),
            versions: selection.versions(),
        }
    }

    #[test]
    fn agent_exports_without_a_window_and_defers_math_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("notes.sqlite"), Arc::default()).unwrap();
        let path = dir.path().join("out");
        let run = |format: &str| {
            export_for_agent(
                &store,
                dir.path(),
                &["lecture".into()],
                serde_json::from_value(json!({"format":format,"layout":"combined"})).unwrap(),
                &path,
            )
            .unwrap()
        };
        assert!(matches!(run("html"), AgentExport::Empty));
        let note = fixture_note(
            json!([{"type":"paragraph","content":[{"type":"math","attrs":{"latex":"x"}}]}]),
        );
        notes::upsert(&store, &note).unwrap();
        assert!(matches!(run("html"), AgentExport::Math));
        assert!(!path.exists());
        let note = fixture_note(
            json!([{"type":"paragraph","content":[{"type":"text","text":"Lecture text"}]}]),
        );
        notes::upsert(&store, &note).unwrap();
        for format in ["markdown", "html", "docx"] {
            assert!(matches!(run(format), AgentExport::Written));
            let bytes = fs::read(&path).unwrap();
            if format == "docx" {
                assert!(bytes.starts_with(b"PK"));
            } else {
                assert!(String::from_utf8(bytes).unwrap().contains("Lecture text"));
            }
        }
    }

    #[test]
    fn reads_selected_notes_and_streams_images_into_the_zip() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(&directory.path().join("notes.sqlite"), Arc::default()).unwrap();
        let root = directory.path().join("assets");
        let asset = put_asset_bytes(&store, &root, b"image bytes", "image/png".into()).unwrap();
        let note = fixture_note(json!([
            {"type": "paragraph", "content": [{"type": "text", "text": "My lecture"}]},
            {"type": "image", "attrs": {"assetId": asset.id}},
        ]));
        notes::upsert(&store, &note).unwrap();
        let options: ExportOptions = serde_json::from_value(json!({
            "format": "markdown", "layout": "combined"
        }))
        .unwrap();
        let selection = Selection::load(
            &store,
            &root,
            &["lecture".into(), "lecture".into(), "missing".into()],
            options.format,
        )
        .unwrap();
        assert_eq!(selection.notes.len(), 1);
        let expected = expected(&selection, &options);
        assert_eq!(expected.name, "lecture.zip");

        let path = directory.path().join(&expected.name);
        render_and_write(&path, selection, options, expected, None).unwrap();

        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        assert_eq!(archive.len(), 2);
        let mut markdown = String::new();
        archive
            .by_name("lecture.md")
            .unwrap()
            .read_to_string(&mut markdown)
            .unwrap();
        let asset_path = format!("assets/{}.png", asset.id);
        assert!(markdown.contains("My lecture"));
        assert!(markdown.contains(&asset_path));
        let mut image = Vec::new();
        archive
            .by_name(&asset_path)
            .unwrap()
            .read_to_end(&mut image)
            .unwrap();
        assert_eq!(image, b"image bytes");
    }

    #[test]
    fn writes_single_html_with_the_previews_math_and_refuses_stale_versions() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(&directory.path().join("notes.sqlite"), Arc::default()).unwrap();
        let mut note = fixture_note(json!([
            {"type": "paragraph", "content": [{"type": "math", "attrs": {"latex": "x^2"}}]},
            {"type": "mathBlock", "attrs": {"latex": "x^2"}}
        ]));
        notes::upsert(&store, &note).unwrap();
        let options: ExportOptions = serde_json::from_value(json!({
            "format": "html", "layout": "combined",
            "math": {
                "inline": {"x^2": "<math>inline</math>"},
                "display": {"x^2": "<math>display</math>"}
            }
        }))
        .unwrap();
        let load = || {
            Selection::load(
                &store,
                directory.path(),
                &["lecture".into()],
                options.format,
            )
            .unwrap()
        };
        let selection = load();
        let expressions = MathExpressions::collect(&selection.notes);
        assert_eq!(expressions.inline, BTreeSet::from(["x^2".into()]));
        assert_eq!(expressions.display, BTreeSet::from(["x^2".into()]));
        let preview = expected(&selection, &options);
        assert_eq!(preview.name, "lecture.html");
        let old_preview = expected(&selection, &options);
        let target = directory.path().join(&preview.name);
        render_and_write(&target, selection, options.clone(), preview, None).unwrap();
        let html = fs::read_to_string(&target).unwrap();
        assert!(html.contains("<math>inline</math>"));
        assert!(html.contains("<math>display</math>"));

        note.updated_at = "2026-09-02T08:00:00.000Z".into();
        notes::upsert(&store, &note).unwrap();
        let error = render_and_write(&target, load(), options, old_preview, None).unwrap_err();
        assert_eq!(error.to_string(), CONFLICT);
        assert_eq!(fs::read_to_string(target).unwrap(), html);
    }

    #[test]
    fn cancelling_before_the_rename_preserves_the_previous_file() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("notes.md");
        fs::write(&target, b"previous export").unwrap();
        let cancelled = AtomicBool::new(false);
        let error = write_atomically(&target, Some(&cancelled), |temp| {
            temp.write_all(b"new export").map_err(failure)?;
            cancelled.store(true, Ordering::Relaxed);
            Ok(())
        })
        .unwrap_err();
        assert_eq!(error.to_string(), CANCELLED);
        assert_eq!(fs::read(&target).unwrap(), b"previous export");
        assert_eq!(directory.path().read_dir().unwrap().count(), 1);
    }
}
