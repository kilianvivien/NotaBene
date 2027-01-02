//! NotaBene's desktop shell.
//!
//! The Rust side owns three things the web layer cannot: the SQLite note store,
//! the loopback MCP server, and (later) the native bridges for TTS, Spotlight,
//! and QuickLook. The shared core handles format work such as exports. The
//! editor and AI orchestration stay in TypeScript.

mod accessibility;
mod agents;
mod ai;
mod apple_fm;
mod asr;
mod asset_protocol;
mod backup;
mod commands;
mod compact;
mod db;
mod dictation;
mod document_import;
mod folder_import;
mod grants;
mod launch;
#[cfg(test)]
mod ipc_types;
mod mcp;
mod menu;
mod note_export;
mod notion_import;
mod ocr;
mod recording;
mod semantic;
mod settings;
mod storage;
mod tls;
mod tts;
mod web;
mod window_frame;

use tauri::{Emitter, Manager};
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Bring the main window back, from the Dock, the menu-bar icon, a second
/// launch or the global quick-note shortcut.
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// The process's exit code, when it was started as one of NotaBene's helpers
/// (messages for the Claude app, the local search model) and not as NotaBene.
pub fn run_as_helper() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    match args.next()?.as_str() {
        mcp::stdio::FLAG => Some(mcp::stdio::main(args.next())),
        semantic::e5::FLAG => Some(semantic::e5::main(args.next())),
        _ => None,
    }
}

pub fn run() {
    // Before anything can build an HTTPS client — see `tls`.
    tls::ensure_provider();

    let builder = tauri::Builder::default();
    // Register this first. A second process must hand off before it can open a
    // store, start a backup scheduler, or bind its own MCP listener.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        show_main_window(app);
    }));

    builder
        // Menu clicks carry no behaviour here — the id goes straight to the
        // webview, which runs it through the same command router a keyboard
        // shortcut uses. See `src/lib/commands/appCommands.ts`.
        // A menu-bar icon item first brings the window forward: the quick
        // action has to show what it opens, and NotaBene may be hidden.
        .on_menu_event(|app, event| {
            let id = event.id().0.as_str();
            if id == menu::TRAY_SHOW_ID {
                show_main_window(app);
            } else if let Some(command) = id.strip_prefix(menu::TRAY_PREFIX) {
                show_main_window(app);
                let _ = app.emit(menu::MENU_COMMAND_EVENT, command.to_string());
            } else {
                let _ = app.emit(menu::MENU_COMMAND_EVENT, id.to_string());
            }
        })
        // While the menu-bar icon is shown, closing the window hides it: the
        // icon is how the student gets it back, reminders keep firing, and an
        // open note keeps its state. Quit (the icon's menu, or Cmd-Q) ends the
        // app. With the icon turned off, closing behaves as it always has.
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && menu::tray_shown(window.app_handle()) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            #[cfg(not(desktop))]
            let _ = (window, event);
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        // Task reminders. Delivery is best-effort by design: nothing here runs
        // when the app is closed, and the sweep in the webview catches up on
        // launch instead of a background service doing it.
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed
                        && shortcut.matches(
                            tauri_plugin_global_shortcut::Modifiers::SUPER
                                | tauri_plugin_global_shortcut::Modifiers::SHIFT,
                            tauri_plugin_global_shortcut::Code::KeyQ,
                        )
                    {
                        let _ = app.emit(menu::MENU_COMMAND_EVENT, "note.quick");
                        show_main_window(app);
                    }
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol(asset_protocol::SCHEME, asset_protocol::handle)
        .setup(|app| {
            let handle = app.handle();

            // First, so the window does not sit at its default size while the
            // store opens.
            if let Some(window) = app.get_webview_window("main") {
                window_frame::remember(&window);
            }

            // Opening the store runs migrations. Failing here is fatal on
            // purpose: a note app that cannot reach its library should say so
            // loudly rather than start up looking empty.
            let mut library_access = db::location::LibraryAccess::initialize(handle)?;
            let path = library_access.database_path();
            let events = handle.clone();
            let store = db::Store::open(&path, library_access.read_only_flag())?;
            let index = semantic::start(handle, store.clone());
            let store = store.with_changes(move |change| {
                use notabene_store::db::LibraryChange;
                if matches!(
                    change,
                    LibraryChange::Notes
                        | LibraryChange::NoteEdited(_)
                        | LibraryChange::PdfIndex
                        | LibraryChange::Library
                ) {
                    let _ = index.try_send(());
                }
                // The window made this save and has its receipt. Announcing it
                // again would cost it a second update in the middle of typing.
                if matches!(change, LibraryChange::NoteEdited(_)) {
                    return;
                }
                let _ = events.emit_to("main", "library-change", change);
            });

            // A quick check is cheap enough to run on every launch and catches
            // the damage that matters. It is recorded, not raised: a database
            // that still opens is one the user can still export out of, and
            // refusing to start would take that away at exactly the wrong
            // moment. Settings → Data & Storage surfaces whatever lands here.
            let startup_integrity = store
                .integrity_problems(true)
                .unwrap_or_else(|error| vec![error.to_string()]);
            if !startup_integrity.is_empty() {
                eprintln!("database integrity warnings: {startup_integrity:?}");
            }
            app.manage(storage::StartupIntegrity(startup_integrity));
            if store.is_newer()? {
                library_access.yield_to_newer();
            }
            library_access.start_monitor(store.clone());
            app.manage(store);
            app.manage(library_access);
            app.manage(folder_import::ImportRoots::default());
            app.manage(folder_import::FolderImportCancel::default());
            app.manage(grants::Grants::load(handle));
            app.manage(backup::BackupJobs::default());
            app.manage(note_export::ExportJobs::default());
            app.manage(recording::ActiveRecordings::default());
            app.manage(dictation::DictationState::default());
            app.manage(asr::live::LiveTranscripts::default());

            #[cfg(desktop)]
            app.global_shortcut().register("CmdOrCtrl+Shift+Q")?;

            // Unlike the store, a failed secrets migration is not fatal: the
            // keys are still readable where they are, and refusing to launch
            // over housekeeping would be the worse outcome.
            if let Err(error) = settings::migrate_secrets(handle) {
                eprintln!("secrets migration skipped: {error}");
            }

            ai::init(handle);
            asr::init(handle);
            notion_import::init(handle);
            document_import::init(handle);
            apple_fm::init(handle);
            app.manage(tts::VoxtralManager::new(handle).map_err(std::io::Error::other)?);
            app.manage(tts::KokoroManager::new(handle).map_err(std::io::Error::other)?);
            mcp::init(handle);
            agents::init(handle);
            accessibility::watch(handle.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            accessibility::reduce_transparency,
            launch::launch_started_at,
            storage::storage_summary,
            storage::library_access_status,
            storage::library_relocate,
            storage::db_integrity_check,
            storage::backups_dir,
            storage::exports_dir,
            storage::backups_list,
            storage::backups_read,
            storage::backups_prune,
            backup::backups_cancel,
            backup::backups_write,
            backup::backups_inspect,
            backup::backups_restore,
            commands::library_init,
            commands::library_save_annotations,
            commands::library_edit_task_link,
            commands::library_organization_command,
            commands::library_list_courses,
            commands::library_delete_course,
            commands::library_list_sections,
            commands::library_delete_section,
            commands::library_query_notes,
            commands::library_semantic_notes,
            commands::library_search_corrections,
            commands::library_count_notes,
            commands::library_search_notes,
            commands::library_get_note,
            commands::library_create_notes,
            commands::library_resolve_wiki_title,
            commands::library_find_lecture_note,
            commands::library_list_imported_notes,
            commands::library_list_note_titles,
            commands::library_move_history,
            commands::library_observe_run,
            commands::library_record_run,
            commands::library_undo_run,
            commands::library_save_steps,
            commands::journal_write_steps,
            commands::library_edit_note,
            commands::library_review_command,
            commands::library_apply_note_batch,
            commands::library_apply_note_selection,
            commands::library_purge_note,
            commands::library_list_backlinks,
            commands::library_graph,
            commands::library_meaning_graph,
            commands::library_list_unlinked_mentions,
            commands::library_list_tags,
            commands::library_delete_tag,
            commands::library_merge_tags,
            commands::library_list_snapshots,
            commands::library_get_snapshot,
            commands::library_create_snapshot,
            commands::library_prune_snapshots,
            commands::library_purge_trash,
            commands::journal_pending,
            commands::journal_recover,
            commands::journal_discard,
            commands::library_list_attachments,
            commands::library_replace_recording_asset,
            commands::library_delete_attachment,
            commands::library_list_assets,
            commands::assets_put,
            commands::assets_get,
            commands::assets_read_range,
            commands::assets_stat,
            commands::assets_collect_garbage,
            compact::assets_compact_audio,
            compact::library_list_recordings,
            commands::library_list_saved_searches,
            commands::library_delete_saved_search,
            commands::library_list_note_texts,
            commands::library_list_course_terms,
            commands::library_delete_course_term,
            web::web_fetch_page,
            web::web_fetch_calendar,
            web::wikipedia_search,
            commands::library_record_command,
            commands::library_task_batch,
            commands::library_task_command,
            commands::library_claim_reminders,
            commands::library_list_tasks,
            commands::library_get_task,
            commands::library_search_tasks,
            commands::library_trash_tasks,
            commands::library_restore_tasks,
            commands::library_purge_trashed_tasks,
            commands::library_list_due_reminders,
            commands::library_list_task_note_links,
            commands::library_list_templates,
            commands::library_delete_template,
            commands::library_export,
            commands::library_import,
            commands::export_write,
            note_export::export_preview,
            note_export::export_write_notes,
            note_export::export_cancel,
            note_export::export_write_anki,
            document_import::document_import_bytes,
            document_import::document_import_pdf_ocr,
            document_import::document_import_cancel,
            document_import::document_pdf_page_text,
            commands::related_similarity,
            commands::related_by_meaning,
            semantic::search_model_choose,
            semantic::search_model_status,
            semantic::search_model_get_apple,
            semantic::search_model_download,
            semantic::search_model_cancel_download,
            semantic::search_model_remove,
            commands::pdf_index_pending,
            commands::pdf_index_attachment,
            folder_import::folder_import_pick,
            grants::dialog_pick_files,
            grants::dialog_pick_save,
            grants::dialog_pick_folder,
            folder_import::folder_scan,
            folder_import::folder_read,
            folder_import::folder_import_notes,
            folder_import::folder_import_cancel,
            notion_import::notion_open,
            notion_import::notion_read,
            notion_import::notion_close,
            ocr::ocr_available,
            ocr::ocr_languages,
            ocr::ocr_recognize_page,
            recording::recording_begin,
            recording::recording_append,
            recording::recording_finish,
            recording::recording_discard,
            recording::recording_interrupted,
            recording::recording_probe,
            settings::settings_load,
            settings::settings_save,
            settings::secrets_get,
            settings::secrets_set,
            settings::secrets_remove,
            settings::secrets_list_keys,
            ai::ai_request,
            ai::ai_stream,
            ai::ai_cancel,
            dictation::dictation_run,
            dictation::dictation_audio,
            dictation::dictation_cancel,
            asr::asr_prepare,
            asr::asr_cancel,
            asr::asr_release,
            asr::asr_apple_status,
            asr::asr_apple_install,
            asr::asr_apple_detect,
            asr::asr_apple_transcribe,
            asr::live::asr_live_start,
            asr::live::asr_live_audio,
            asr::live::asr_live_stop,
            asr::live::asr_live_cancel,
            asr::live::asr_live_transcript,
            asr::live::asr_live_unwritten,
            asr::live::asr_live_discard,
            apple_fm::apple_fm_preflight,
            apple_fm::apple_fm_start,
            apple_fm::apple_fm_stop,
            apple_fm::apple_fm_status,
            apple_fm::apple_fm_count_tokens,
            tts::tts_system_available,
            tts::tts_system_voices,
            tts::tts_system_synthesize,
            tts::tts_voxtral_status,
            tts::tts_voxtral_install,
            tts::tts_voxtral_cancel_install,
            tts::tts_voxtral_remove,
            tts::tts_voxtral_unload,
            tts::tts_voxtral_voices,
            tts::tts_voxtral_synthesize,
            tts::tts_kokoro_status,
            tts::tts_kokoro_install,
            tts::tts_kokoro_cancel_install,
            tts::tts_kokoro_remove,
            tts::tts_kokoro_unload,
            tts::tts_kokoro_voices,
            tts::tts_kokoro_synthesize,
            menu::menu_apply,
            menu::tray_apply,
            mcp::mcp_start_server,
            mcp::mcp_stop_server,
            mcp::mcp_server_status,
            mcp::mcp_bridge_respond,
            agents::acp_engines,
            agents::acp_check,
            agents::acp_chat_open,
            agents::acp_chat_view,
            agents::acp_chat_send,
            agents::acp_read_only,
            agents::acp_chat_stop,
            agents::acp_chat_answer,
            agents::acp_chat_sign_in,
            agents::acp_chat_choose,
            agents::acp_chat_journal,
            agents::acp_chat_undone,
            agents::acp_chat_close,
            agents::acp_chats,
            agents::acp_chat_read,
            agents::acp_chat_delete,
            agents::acp_chats_storage,
            agents::acp_chats_clear,
            mcp::agent_write,
            mcp::agent_read,
            mcp::agent_step,
            mcp::mcp_editor_lease,
            mcp::mcp_set_untitled,
            mcp::mcp_connect_claude,
            mcp::mcp_disconnect_claude,
        ])
        .build(tauri::generate_context!())
        .expect("error while building NotaBene")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                ai::shutdown(app);
                apple_fm::shutdown(app);
                document_import::shutdown(app);
                asr::live::shutdown(app);
                agents::shutdown(app);
            }
            // Clicking the Dock icon with the window hidden to the menu bar.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => show_main_window(app),
            _ => {}
        });
}
