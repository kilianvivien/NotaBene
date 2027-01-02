//! Tauri commands — the IPC surface the TypeScript adapters call.
//!
//! Desktop handlers pass typed requests to the native store. The shared core
//! owns task, organization and attachment rules. Agent and user edits enter
//! through the same command wrappers.

use base64::Engine;
use notabene_core::note::batch::{NoteBatch, NoteBatchError};
use notabene_core::note::steps::{EditorChange, EditorReceipt};
use notabene_core::note::undo::run;
use notabene_core::note::{NewNote, NoteEdit, NoteSelection, SelectionPlan};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

use crate::db::journal::PendingRecovery;
use crate::db::location::LibraryAccess;
use crate::db::model::{
    Asset, Attachment, Backlink, Course, CourseTerm, ImportedNote, Library, LibraryGraph,
    MeaningGraph, Note, NoteMatch, NoteQuery, NoteSummary, NoteTemplate, NoteText, NoteTitle,
    SavedSearch, Section, Snapshot, SnapshotMeta, SnapshotRetentionPolicy, Tag, Task, TaskNoteLink,
    TaskQuery, UnlinkedMention,
};
use crate::db::{
    assets, collections, graph, journal, notes, organization, runs, tasks, transfer, vocabulary,
    DbError, DbResult, Store,
};

pub(crate) fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

// -- lifecycle ---------------------------------------------------------------

#[tauri::command]
pub fn library_save_annotations(
    store: State<'_, Store>,
    expected: Attachment,
    updated: Attachment,
) -> DbResult<bool> {
    assets::save_annotations(&store, &expected, &updated)
}

#[tauri::command]
pub fn library_edit_task_link(
    store: State<'_, Store>,
    task_id: String,
    note_id: String,
    linked: bool,
) -> DbResult<Vec<String>> {
    tasks::edit_link(&store, &task_id, &note_id, linked)
}

#[tauri::command]
pub fn library_init(store: State<'_, Store>) -> DbResult<()> {
    // Opening the store already ran migrations; this exists so the frontend has
    // one call that proves the database is reachable before it renders.
    store.ping()
}

#[tauri::command]
pub fn pdf_index_pending(
    store: State<'_, crate::db::Store>,
) -> crate::db::DbResult<Vec<(String, String)>> {
    crate::db::pdf_index::pending(&store)
}

#[tauri::command]
pub async fn pdf_index_attachment(
    jobs: State<'_, crate::document_import::DocumentJobs>,
    access: State<'_, crate::db::location::LibraryAccess>,
    store: State<'_, crate::db::Store>,
    attachment_id: String,
    asset_id: String,
) -> Result<(), String> {
    let pages = (1..=notabene_docparse_client::protocol::MAX_TEXT_PAGES as u32).collect();
    let result = crate::document_import::document_pdf_page_text(
        jobs,
        access,
        asset_id.clone(),
        pages,
        Some(format!("index-{}", rand::random::<u64>())),
    )
    .await?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::pdf_index::publish(&store, &attachment_id, &asset_id, result)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn related_similarity(
    store: State<'_, Store>,
    texts: Vec<String>,
) -> Result<Vec<f64>, String> {
    score_related(store.inner().clone(), texts).await
}

#[tauri::command]
pub async fn related_by_meaning(
    store: State<'_, Store>,
    note_id: String,
) -> Result<Vec<notabene_core::related::Related>, String> {
    let store = store.inner().clone();
    let read = move || crate::semantic::close_to(&store, &note_id);
    let close = tauri::async_runtime::spawn_blocking(read).await;
    close.map_err(|e| e.to_string())
}

pub(crate) async fn score_related(store: Store, texts: Vec<String>) -> Result<Vec<f64>, String> {
    if !(2..=6).contains(&texts.len()) || texts.iter().any(|text| text.len() > 4096) {
        return Err("invalid excerpts".into());
    }
    let read = move || crate::semantic::similarity(&store, &texts);
    let scores = tauri::async_runtime::spawn_blocking(read).await;
    scores.map_err(|e| e.to_string())
}

// -- courses & sections ------------------------------------------------------

#[tauri::command]
pub fn library_organization_command(
    store: State<'_, Store>,
    command: notabene_core::organization::OrganizationCommand,
) -> DbResult<notabene_core::organization::OrganizationPlan> {
    organization::execute(
        &store,
        command,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[tauri::command]
pub fn library_list_courses(store: State<'_, Store>) -> DbResult<Vec<Course>> {
    organization::list_courses(&store)
}

#[tauri::command]
pub fn library_delete_course(store: State<'_, Store>, course_id: String) -> DbResult<()> {
    organization::delete_course(&store, &course_id)
}

#[tauri::command]
pub fn library_list_sections(store: State<'_, Store>, course_id: String) -> DbResult<Vec<Section>> {
    organization::list_sections(&store, &course_id)
}

#[tauri::command]
pub fn library_delete_section(store: State<'_, Store>, section_id: String) -> DbResult<()> {
    organization::delete_section(&store, &section_id)
}

// -- notes -------------------------------------------------------------------

#[tauri::command]
pub fn library_query_notes(
    store: State<'_, Store>,
    query: NoteQuery,
) -> DbResult<Vec<NoteSummary>> {
    notes::query(&store, &query)
}

#[tauri::command]
pub async fn library_semantic_notes(
    store: State<'_, Store>,
    query: NoteQuery,
    typed: bool,
) -> DbResult<Vec<NoteSummary>> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let embed = if typed {
            crate::semantic::typed_vector
        } else {
            crate::semantic::query_vector
        };
        notabene_store::db::semantic::supplements(&store, &query, embed)
    })
    .await
    .map_err(|error| DbError::Other(error.to_string()))?
}

/// Words of the library that a search which found nothing may have meant.
#[tauri::command]
pub async fn library_search_corrections(
    store: State<'_, Store>,
    query: NoteQuery,
) -> DbResult<Vec<notabene_store::db::spelling::Correction>> {
    let store = store.inner().clone();
    let read = move || notabene_store::db::spelling::corrections(&store, &query);
    let found = tauri::async_runtime::spawn_blocking(read).await;
    found.map_err(|error| DbError::Other(error.to_string()))?
}

#[tauri::command]
pub fn library_count_notes(store: State<'_, Store>, query: NoteQuery) -> DbResult<i64> {
    notes::count(&store, &query)
}

/// The same query, scored. Retrieval's entry point — see `db::notes::search`.
#[tauri::command]
pub fn library_search_notes(store: State<'_, Store>, query: NoteQuery) -> DbResult<Vec<NoteMatch>> {
    notes::search(&store, &query)
}

#[tauri::command]
pub fn library_get_note(store: State<'_, Store>, note_id: String) -> DbResult<Option<Note>> {
    notes::get(&store, &note_id)
}

#[tauri::command]
pub fn library_create_notes(store: State<'_, Store>, inputs: Vec<NewNote>) -> DbResult<Vec<Note>> {
    notes::create(
        &store,
        inputs,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

/// The note a bare `[[Title]]` points at. Shares its query with the backlink
/// index, so a link never navigates somewhere the inspector does not list.
#[tauri::command]
pub fn library_resolve_wiki_title(
    store: State<'_, Store>,
    title: String,
) -> DbResult<Option<String>> {
    notes::resolve_wiki_title(&store, &title)
}

/// Today's lecture note for one meeting, by its `lecture_key`.
#[tauri::command]
pub fn library_find_lecture_note(
    store: State<'_, Store>,
    lecture_key: String,
) -> DbResult<Option<String>> {
    notes::find_lecture_note(&store, &lecture_key)
}

/// The notes one importer wrote, for planning a re-import of the same source.
#[tauri::command]
pub fn library_list_imported_notes(
    store: State<'_, Store>,
    prefix: String,
) -> DbResult<Vec<ImportedNote>> {
    notes::list_imported(&store, &prefix)
}

#[tauri::command]
pub fn library_list_note_titles(store: State<'_, Store>) -> DbResult<Vec<NoteTitle>> {
    notes::list_titles(&store)
}

#[tauri::command]
pub fn library_move_history(
    store: State<'_, Store>,
    requests: Vec<notabene_core::note::undo::UndoRequest>,
) -> DbResult<Vec<notabene_core::note::undo::UndoOutcome>> {
    notes::move_history(&store, requests, &now(), || format!("snap_{}", uuid_like()))
}

/// The rows an agent's call can change, read before it runs.
#[tauri::command]
pub fn library_observe_run(
    store: State<'_, Store>,
    run_id: String,
    tool: String,
    args: serde_json::Value,
) -> DbResult<run::RunSeen> {
    runs::observe(&store, &run_id, &run::Watch::new(&tool, &args))
}

/// Read them again and add the difference to the run's journal.
#[tauri::command]
pub fn library_record_run(
    store: State<'_, Store>,
    run_id: String,
    tool: String,
    args: serde_json::Value,
    before: run::RunSeen,
    made: Option<run::RunMade>,
    mut journal: run::RunJournal,
) -> DbResult<run::RunJournal> {
    let after = runs::observe(&store, &run_id, &run::Watch::new(&tool, &args))?;
    journal.record(&tool, before, after, made);
    Ok(journal)
}

#[tauri::command]
pub fn library_undo_run(
    store: State<'_, Store>,
    run_id: String,
    journal: run::RunJournal,
    held: std::collections::HashMap<String, String>,
) -> DbResult<run::RunUndo> {
    runs::undo(&store, &run_id, &journal, &held, &now(), || {
        format!("snap_{}", uuid_like())
    })
}

#[tauri::command]
pub fn library_save_steps(
    store: State<'_, Store>,
    change: EditorChange,
    cause: Option<String>,
) -> DbResult<Option<EditorReceipt>> {
    notes::save_steps(
        &store,
        change,
        cause,
        &format!("snap_{}", uuid_like()),
        &now(),
    )
}

#[tauri::command]
pub fn journal_write_steps(store: State<'_, Store>, change: EditorChange) -> DbResult<bool> {
    journal::write_steps(&store, change, &now())
}

#[tauri::command]
pub fn library_edit_note(store: State<'_, Store>, edit: NoteEdit) -> DbResult<Option<Note>> {
    notes::edit(&store, edit, &format!("snap_{}", uuid_like()), &now())
}

#[tauri::command]
pub fn library_review_command(
    store: State<'_, Store>,
    command: notabene_core::review::ReviewCommand,
) -> DbResult<Result<notabene_core::review::ReviewPlan, notabene_core::review::ReviewError>> {
    notes::review(
        &store,
        command,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        || format!("snap_{}", uuid_like()),
    )
}

#[tauri::command]
pub fn library_apply_note_batch(
    store: State<'_, Store>,
    command: NoteBatch,
    run_id: Option<String>,
    editor_id: Option<String>,
) -> DbResult<Result<Option<Note>, NoteBatchError>> {
    notes::apply_batch(
        &store,
        command,
        run_id.as_deref(),
        editor_id.as_deref(),
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        || format!("snap_{}", uuid_like()),
    )
}

#[tauri::command]
pub fn library_apply_note_selection(
    store: State<'_, Store>,
    command: NoteSelection,
) -> DbResult<SelectionPlan> {
    notes::apply_selection(
        &store,
        &command,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[tauri::command]
pub fn library_purge_note(store: State<'_, Store>, note_id: String) -> DbResult<()> {
    notes::purge(&store, &note_id)
}

/// The whole library as nodes and links, for the graph view.
///
/// `async` over `spawn_blocking` because a synchronous command runs on the
/// main thread, and with `mentions` this reads every note's text: on a large
/// library that is long enough to stall the window it is about to draw in.
#[tauri::command]
pub async fn library_graph(app: AppHandle, mentions: bool) -> DbResult<LibraryGraph> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        graph::read(&store, mentions)
    })
    .await
    .map_err(|error| DbError::Other(format!("graph read failed: {error}")))?
}

/// Notes close in meaning, for the graph's opt-in lines. `null` when this
/// Mac has no sentence model. A full comparison of every note's vector, so
/// it stays off the main thread like the graph read itself.
#[tauri::command]
pub async fn library_meaning_graph(app: AppHandle) -> DbResult<Option<MeaningGraph>> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        crate::semantic::neighbours(&store)
    })
    .await
    .map_err(|error| DbError::Other(format!("meaning read failed: {error}")))
}

/// Live notes that name this one by title without linking to it.
#[tauri::command]
pub async fn library_list_unlinked_mentions(
    app: AppHandle,
    note_id: String,
) -> DbResult<Vec<UnlinkedMention>> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        graph::list_unlinked_mentions(&store, &note_id)
    })
    .await
    .map_err(|error| DbError::Other(format!("mention scan failed: {error}")))?
}

#[tauri::command]
pub fn library_list_backlinks(store: State<'_, Store>, note_id: String) -> DbResult<Vec<Backlink>> {
    notes::list_backlinks(&store, &note_id)
}

// -- tags --------------------------------------------------------------------

#[tauri::command]
pub fn library_list_tags(store: State<'_, Store>) -> DbResult<Vec<Tag>> {
    organization::list_tags(&store)
}

#[tauri::command]
pub fn library_delete_tag(store: State<'_, Store>, tag_id: String) -> DbResult<()> {
    organization::delete_tag(&store, &tag_id)
}

#[tauri::command]
pub fn library_merge_tags(
    store: State<'_, Store>,
    from_tag_id: String,
    into_tag_id: String,
) -> DbResult<()> {
    organization::merge_tags(&store, &from_tag_id, &into_tag_id)
}

// -- versions ----------------------------------------------------------------

#[tauri::command]
pub fn library_list_snapshots(
    store: State<'_, Store>,
    note_id: String,
) -> DbResult<Vec<SnapshotMeta>> {
    notes::list_snapshots(&store, &note_id)
}

#[tauri::command]
pub fn library_get_snapshot(
    store: State<'_, Store>,
    snapshot_id: String,
) -> DbResult<Option<Snapshot>> {
    notes::get_snapshot(&store, &snapshot_id)
}

#[tauri::command]
pub fn library_create_snapshot(
    store: State<'_, Store>,
    note_id: String,
    cause: String,
    run_id: Option<String>,
) -> DbResult<Snapshot> {
    let id = format!("snap_{}", uuid_like());
    notes::create_snapshot(&store, &id, &note_id, &cause, run_id.as_deref(), &now())
}

#[tauri::command]
pub fn library_prune_snapshots(
    store: State<'_, Store>,
    note_id: String,
    policy: SnapshotRetentionPolicy,
) -> DbResult<()> {
    notes::prune_snapshots(&store, &note_id, &policy)
}

#[tauri::command]
pub fn library_purge_trash(store: State<'_, Store>, trashed_before: String) -> DbResult<usize> {
    notes::purge_trash(&store, &trashed_before)
}

// -- crash recovery ----------------------------------------------------------

#[tauri::command]
pub fn journal_pending(store: State<'_, Store>) -> DbResult<Vec<PendingRecovery>> {
    journal::pending(&store)
}

#[tauri::command]
pub fn journal_recover(store: State<'_, Store>, offer: PendingRecovery) -> DbResult<Option<Note>> {
    journal::recover(&store, &offer, &format!("snap_{}", uuid_like()), &now())
}

#[tauri::command]
pub fn journal_discard(store: State<'_, Store>, offer: PendingRecovery) -> DbResult<bool> {
    journal::discard(&store, &offer)
}

// -- assets & attachments ----------------------------------------------------

#[tauri::command]
pub fn library_list_attachments(
    store: State<'_, Store>,
    note_id: String,
) -> DbResult<Vec<Attachment>> {
    assets::list_attachments(&store, &note_id)
}

#[tauri::command]
pub fn library_replace_recording_asset(
    store: State<'_, Store>,
    previous_id: String,
    replacement_id: String,
) -> DbResult<()> {
    assets::replace_recording_asset(&store, &previous_id, &replacement_id)
}

#[tauri::command]
pub fn library_delete_attachment(store: State<'_, Store>, attachment_id: String) -> DbResult<()> {
    assets::delete_attachment(&store, &attachment_id)
}

#[tauri::command]
pub fn library_list_assets(store: State<'_, Store>) -> DbResult<Vec<Asset>> {
    assets::list_assets(&store)
}

pub(crate) fn asset_file_path(
    access: &LibraryAccess,
    asset_id: &str,
) -> DbResult<std::path::PathBuf> {
    sharded_asset_path(&access.assets_path(), asset_id)
}

pub(crate) fn sharded_asset_path(
    root: &std::path::Path,
    asset_id: &str,
) -> DbResult<std::path::PathBuf> {
    if asset_id.len() < 2
        || !asset_id
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return Err(DbError::Other("invalid asset id".into()));
    }
    Ok(root.join(&asset_id[..2]).join(asset_id))
}

/// The header that carries a stored asset's MIME type beside a raw body.
const ASSET_MIME_HEADER: &str = "x-notabene-mime";

/// Hash and store bytes; idempotent, as the content address makes it.
pub(crate) fn put_asset_bytes(
    store: &Store,
    access_root: &std::path::Path,
    bytes: &[u8],
    mime: String,
) -> DbResult<Asset> {
    let digest = Sha256::digest(bytes);
    let id = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let asset = Asset {
        id: id.clone(),
        mime,
        bytes: i64::try_from(bytes.len())
            .map_err(|_| DbError::Other("asset is too large".into()))?,
        width: None,
        height: None,
        created_at: now(),
    };

    let path = access_root.join(&id[..2]).join(&id);
    if !path.exists() {
        let parent = path
            .parent()
            .ok_or_else(|| DbError::Other("asset path has no parent".into()))?;
        std::fs::create_dir_all(parent).map_err(|error| DbError::Other(error.to_string()))?;
        let temporary = parent.join(format!(".{id}.tmp"));
        std::fs::write(&temporary, bytes).map_err(|error| DbError::Other(error.to_string()))?;
        std::fs::rename(&temporary, &path).map_err(|error| DbError::Other(error.to_string()))?;
    }
    assets::upsert_asset(store, &asset)?;
    Ok(asset)
}

/// The body is the asset's raw bytes (plan §6 item 1): base64 cost a third
/// more on the wire and a decode on each side. Hashing and the write run off
/// the main thread, which a pasted 40 MB PDF used to hold.
#[tauri::command]
pub async fn assets_put(
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    request: tauri::ipc::Request<'_>,
) -> DbResult<Asset> {
    store.ensure_writable()?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(DbError::Other("asset data must be a binary body".into()));
    };
    let mime = request
        .headers()
        .get(ASSET_MIME_HEADER)
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty() && value.len() <= 255)
        .unwrap_or("application/octet-stream")
        .to_owned();
    let bytes = bytes.clone();
    let store = store.inner().clone();
    let root = access.assets_path();
    tauri::async_runtime::spawn_blocking(move || put_asset_bytes(&store, &root, &bytes, mime))
        .await
        .map_err(|error| DbError::Other(error.to_string()))?
}

/// The raw bytes of a stored asset, for the callers that need them in hand
/// (save, export, drawing). Anything that only shows an asset uses the
/// `nbasset:` scheme instead and never holds the whole file.
#[tauri::command]
pub async fn assets_get(
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    asset_id: String,
) -> DbResult<tauri::ipc::Response> {
    let path = asset_file_path(&access, &asset_id)?;
    let store = store.inner().clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        if assets::stat(&store, &asset_id)?.is_none() {
            return Err(DbError::Other("asset not found".into()));
        }
        std::fs::read(path).map_err(|error| DbError::Other(error.to_string()))
    })
    .await
    .map_err(|error| DbError::Other(error.to_string()))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn assets_stat(store: State<'_, Store>, asset_id: String) -> DbResult<Option<Asset>> {
    assets::stat(&store, &asset_id)
}

/// Read a bounded slice of an existing asset. PDF.js requests only the ranges
/// it needs to open and draw the current page.
#[tauri::command]
pub async fn assets_read_range(
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
    asset_id: String,
    start: u64,
    end: u64,
) -> DbResult<tauri::ipc::Response> {
    const MAX_RANGE: u64 = 1024 * 1024;
    let length = end.saturating_sub(start);
    if length == 0 || length > MAX_RANGE {
        return Err(DbError::Other("invalid asset byte range".into()));
    }
    let path = asset_file_path(&access, &asset_id)?;
    let store = store.inner().clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        use std::io::{Read, Seek, SeekFrom};

        let asset = assets::stat(&store, &asset_id)?;
        if !asset.is_some_and(|asset| u64::try_from(asset.bytes).is_ok_and(|size| end <= size)) {
            return Err(DbError::Other("asset range is unavailable".into()));
        }
        let mut file =
            std::fs::File::open(path).map_err(|error| DbError::Other(error.to_string()))?;
        file.seek(SeekFrom::Start(start))
            .map_err(|error| DbError::Other(error.to_string()))?;
        let mut bytes = vec![0; length as usize];
        file.read_exact(&mut bytes)
            .map_err(|error| DbError::Other(error.to_string()))?;
        Ok(bytes)
    })
    .await
    .map_err(|error| DbError::Other(error.to_string()))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetGarbageResult {
    removed: usize,
    bytes: i64,
}

#[tauri::command]
pub fn assets_collect_garbage(
    store: State<'_, Store>,
    access: State<'_, LibraryAccess>,
) -> DbResult<AssetGarbageResult> {
    store.ensure_writable()?;
    let removed = assets::collect_garbage(&store)?;
    for (id, _) in &removed {
        let path = asset_file_path(&access, id)?;
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(DbError::Other(error.to_string())),
        }
    }
    Ok(AssetGarbageResult {
        removed: removed.len(),
        bytes: removed.iter().map(|(_, bytes)| bytes).sum(),
    })
}

#[tauri::command]
pub fn library_list_saved_searches(store: State<'_, Store>) -> DbResult<Vec<SavedSearch>> {
    collections::list_saved_searches(&store)
}

#[tauri::command]
pub fn library_delete_saved_search(store: State<'_, Store>, search_id: String) -> DbResult<()> {
    collections::delete_saved_search(&store, &search_id)
}

// -- course vocabulary -------------------------------------------------------

#[tauri::command]
pub fn library_list_note_texts(
    store: State<'_, Store>,
    course_id: Option<String>,
) -> DbResult<Vec<NoteText>> {
    vocabulary::list_note_texts(&store, course_id.as_deref())
}

#[tauri::command]
pub fn library_list_course_terms(
    store: State<'_, Store>,
    course_id: Option<String>,
) -> DbResult<Vec<CourseTerm>> {
    vocabulary::list_course_terms(&store, course_id.as_deref())
}

#[tauri::command]
pub fn library_delete_course_term(store: State<'_, Store>, term_id: String) -> DbResult<()> {
    vocabulary::delete_course_term(&store, &term_id)
}

// -- tasks -------------------------------------------------------------------

#[tauri::command]
pub fn library_record_command(
    store: State<'_, Store>,
    command: notabene_core::command::RecordCommand,
) -> DbResult<notabene_core::command::RecordResult> {
    notabene_store::db::command::execute(
        &store,
        command,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[tauri::command]
pub fn library_task_batch(
    store: State<'_, Store>,
    command: notabene_core::command::TaskBatch,
) -> DbResult<notabene_core::command::CalendarSummary> {
    tasks::execute_batch(
        &store,
        command,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[tauri::command]
pub fn library_task_command(
    store: State<'_, Store>,
    command: notabene_core::task::TaskCommand,
) -> DbResult<Result<notabene_core::task::TaskPlan, notabene_core::task::TaskError>> {
    tasks::execute(
        &store,
        command,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[tauri::command]
pub fn library_claim_reminders(store: State<'_, Store>) -> DbResult<Vec<Task>> {
    tasks::claim_reminders(
        &store,
        &chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[tauri::command]
pub fn library_list_tasks(store: State<'_, Store>, query: TaskQuery) -> DbResult<Vec<Task>> {
    tasks::list(&store, &query)
}

#[tauri::command]
pub fn library_get_task(store: State<'_, Store>, task_id: String) -> DbResult<Option<Task>> {
    tasks::get(&store, &task_id)
}

#[tauri::command]
pub fn library_search_tasks(
    store: State<'_, Store>,
    text: String,
    limit: i64,
) -> DbResult<Vec<Task>> {
    tasks::search(&store, &text, limit)
}

#[tauri::command]
pub fn library_trash_tasks(store: State<'_, Store>, task_ids: Vec<String>) -> DbResult<()> {
    tasks::trash(&store, &task_ids, &now())
}

#[tauri::command]
pub fn library_restore_tasks(store: State<'_, Store>, task_ids: Vec<String>) -> DbResult<()> {
    tasks::restore(&store, &task_ids, &now())
}

#[tauri::command]
pub fn library_purge_trashed_tasks(
    store: State<'_, Store>,
    trashed_before: String,
) -> DbResult<i64> {
    tasks::purge_trashed(&store, &trashed_before)
}

#[tauri::command]
pub fn library_list_due_reminders(store: State<'_, Store>) -> DbResult<Vec<Task>> {
    tasks::list_due_reminders(&store, &now())
}

#[tauri::command]
pub fn library_list_task_note_links(store: State<'_, Store>) -> DbResult<Vec<TaskNoteLink>> {
    tasks::list_note_links(&store)
}

#[tauri::command]
pub fn library_list_templates(store: State<'_, Store>) -> DbResult<Vec<NoteTemplate>> {
    collections::list_templates(&store)
}

#[tauri::command]
pub fn library_delete_template(store: State<'_, Store>, template_id: String) -> DbResult<()> {
    collections::delete_template(&store, &template_id)
}

#[tauri::command]
pub fn library_export(store: State<'_, Store>) -> DbResult<Library> {
    transfer::export_library(&store)
}

#[tauri::command]
pub fn library_import(store: State<'_, Store>, library: Library, mode: String) -> DbResult<()> {
    transfer::import_library(&store, &library, &mode)
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPayload {
    path: String,
    data: String,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    destination: Option<String>,
    suggested_name: Option<String>,
    files: Vec<ExportPayload>,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[derive(Debug, Serialize)]
pub struct ExportResult {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Write one file where the student said, or into a folder NotaBene owns.
///
/// The destination must pass `Grants::writable` — a save-panel answer, the
/// exports or backups folder, or the chosen backup folder. Before the
/// 2026-09 review any path under app data, Documents, Downloads or Desktop
/// was accepted, which put the library database and every document the
/// student owns one webview call away from being overwritten.
#[tauri::command]
pub fn export_write(
    app: AppHandle,
    grants: State<'_, crate::grants::Grants>,
    request: ExportRequest,
) -> DbResult<ExportResult> {
    let Some(file) = request.files.first() else {
        return Ok(ExportResult {
            ok: false,
            path: None,
            error: Some("nothing to export".into()),
        });
    };
    if request.files.len() != 1 {
        return Ok(ExportResult {
            ok: false,
            path: None,
            error: Some("multi-file exports must be packaged before writing".into()),
        });
    }
    let destination = request
        .destination
        .or(request.suggested_name)
        .unwrap_or_else(|| file.path.clone());
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&file.data)
        .map_err(|error| DbError::Other(format!("invalid export data: {error}")))?;
    let path = grants
        .writable(&app, std::path::Path::new(&destination))
        .map_err(DbError::Other)?;
    crate::note_export::write_atomically(&path, None, |target| {
        std::io::Write::write_all(target, &bytes).map_err(|error| DbError::Other(error.to_string()))
    })?;
    Ok(ExportResult {
        ok: true,
        path: Some(destination),
        error: None,
    })
}

/// Not a UUID, just a collision-resistant id from the system RNG — the same
/// role nanoid plays on the TypeScript side.
fn uuid_like() -> String {
    use rand::Rng;
    const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let mut rng = rand::rng();
    (0..12)
        .map(|_| ALPHABET[rng.random_range(0..ALPHABET.len())] as char)
        .collect()
}
