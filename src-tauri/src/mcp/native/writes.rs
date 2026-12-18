//! Store-backed MCP writes. Each reads its arguments as the handler's schema
//! does, then commits; the store's change notice refreshes the window's
//! views, as for the app's own commands. The one exception is the text of
//! the note the editor holds (`docs/m3-coediting.md` §2): `run_leased`
//! answers `None` for it, under the same lock the editor takes to open a
//! note, and the caller forwards the call to the window.
use serde_json::Value;

use super::{batch, failure, filing, note_writes, task_writes, WRITE_TIMEOUT};
use crate::db::Store;
use crate::mcp::bridge::Lease;
use crate::mcp::tools::{
    ArchiveNotesParams, CompleteTaskParams, CreateCourseParams, CreateNoteParams, CreateTaskParams,
    LinkMentionsParams, LinkTaskNoteParams, ManageTagsParams, MergeNotesParams, OrganizeParams,
    UpdateNoteParams, UpdateTaskParams, VersionedNotesParams,
};

pub(crate) enum Write {
    CreateTask(CreateTaskParams),
    UpdateTask(UpdateTaskParams),
    CompleteTask(CompleteTaskParams),
    LinkTaskNote(LinkTaskNoteParams),
    TrashNotes(VersionedNotesParams),
    RestoreNotes(VersionedNotesParams),
    ArchiveNotes(ArchiveNotesParams),
    ManageTags(ManageTagsParams),
    CreateCourse(CreateCourseParams),
    Organize(OrganizeParams),
    CreateNote(CreateNoteParams),
    UpdateNote(UpdateNoteParams),
    MergeNotes(MergeNotesParams, String),
    LinkMentions(LinkMentionsParams),
}

impl Write {
    pub fn decode(method: &str, args: Value, untitled: String) -> Result<Self, String> {
        let decode_error = |e: serde_json::Error| e.to_string();
        Ok(match method {
            "create_task" => Self::CreateTask(serde_json::from_value(args).map_err(decode_error)?),
            "update_task" => Self::UpdateTask(serde_json::from_value(args).map_err(decode_error)?),
            "complete_task" => {
                Self::CompleteTask(serde_json::from_value(args).map_err(decode_error)?)
            }
            "link_task_note" => {
                Self::LinkTaskNote(serde_json::from_value(args).map_err(decode_error)?)
            }
            "trash_notes" => Self::TrashNotes(serde_json::from_value(args).map_err(decode_error)?),
            "restore_notes" => {
                Self::RestoreNotes(serde_json::from_value(args).map_err(decode_error)?)
            }
            "archive_notes" => {
                Self::ArchiveNotes(serde_json::from_value(args).map_err(decode_error)?)
            }
            "manage_tags" => Self::ManageTags(serde_json::from_value(args).map_err(decode_error)?),
            "create_course" => {
                Self::CreateCourse(serde_json::from_value(args).map_err(decode_error)?)
            }
            "organize" => Self::Organize(serde_json::from_value(args).map_err(decode_error)?),
            "create_note" => Self::CreateNote(serde_json::from_value(args).map_err(decode_error)?),
            "update_note" => Self::UpdateNote(serde_json::from_value(args).map_err(decode_error)?),
            "link_mentions" => {
                Self::LinkMentions(serde_json::from_value(args).map_err(decode_error)?)
            }
            "merge_notes" => Self::MergeNotes(
                serde_json::from_value(args).map_err(decode_error)?,
                untitled,
            ),
            _ => return Err("Expected a library write".into()),
        })
    }

    pub fn method(&self) -> &'static str {
        match self {
            Self::CreateTask(_) => "create_task",
            Self::UpdateTask(_) => "update_task",
            Self::CompleteTask(_) => "complete_task",
            Self::LinkTaskNote(_) => "link_task_note",
            Self::TrashNotes(_) => "trash_notes",
            Self::RestoreNotes(_) => "restore_notes",
            Self::ArchiveNotes(_) => "archive_notes",
            Self::ManageTags(_) => "manage_tags",
            Self::CreateCourse(_) => "create_course",
            Self::Organize(_) => "organize",
            Self::CreateNote(_) => "create_note",
            Self::UpdateNote(_) => "update_note",
            Self::LinkMentions(..) => "link_mentions",
            Self::MergeNotes(..) => "merge_notes",
        }
    }

    /// The call's arguments as the client sent them, for the activity log.
    pub fn arguments(&self) -> Result<Value, rmcp::ErrorData> {
        let encoded = match self {
            Self::CreateTask(params) => serde_json::to_value(params),
            Self::UpdateTask(params) => serde_json::to_value(params),
            Self::CompleteTask(params) => serde_json::to_value(params),
            Self::LinkTaskNote(params) => serde_json::to_value(params),
            Self::TrashNotes(params) | Self::RestoreNotes(params) => serde_json::to_value(params),
            Self::ArchiveNotes(params) => serde_json::to_value(params),
            Self::ManageTags(params) => serde_json::to_value(params),
            Self::CreateCourse(params) => serde_json::to_value(params),
            Self::Organize(params) => serde_json::to_value(params),
            Self::CreateNote(params) => serde_json::to_value(params),
            Self::UpdateNote(params) => serde_json::to_value(params),
            Self::LinkMentions(params) => serde_json::to_value(params),
            Self::MergeNotes(params, _) => serde_json::to_value(params),
        };
        encoded.map_err(|error| {
            rmcp::ErrorData::internal_error(format!("argument encoding failed: {error}"), None)
        })
    }

    pub fn timeout(&self) -> std::time::Duration {
        WRITE_TIMEOUT
    }

    /// The arguments as the handler's Zod schema returns them, or its error.
    pub(super) fn parse(&self) -> Result<Value, Value> {
        match self {
            Self::CreateTask(params) => task_writes::parse_create(params),
            Self::UpdateTask(params) => task_writes::parse_update(params),
            Self::CompleteTask(params) => task_writes::parse_complete(params),
            Self::LinkTaskNote(params) => task_writes::parse_link(params),
            Self::TrashNotes(params) | Self::RestoreNotes(params) => {
                filing::parse_versioned(params)
            }
            Self::ArchiveNotes(params) => filing::parse_archive(params),
            Self::ManageTags(params) => filing::parse_tags(params),
            Self::CreateCourse(params) => filing::parse_course(params),
            Self::Organize(params) => filing::parse_organize(params),
            Self::CreateNote(params) => note_writes::parse_create(params),
            Self::UpdateNote(params) => note_writes::parse_update(params),
            Self::LinkMentions(params) => batch::parse_links(params),
            Self::MergeNotes(params, _) => batch::parse_merge(params),
        }
    }

    // Forward the entire batch if any source is open. Merges need the
    // editor's flush and save-error check before disposing of their sources.
    fn editor_sources(&self) -> Vec<&str> {
        match self {
            Self::UpdateNote(params) if note_writes::touches_text(params) => vec![&params.note_id],
            Self::MergeNotes(params, _) => {
                params.notes.iter().map(|n| n.note_id.as_str()).collect()
            }
            Self::LinkMentions(params) => {
                params.links.iter().map(|l| l.source_id.as_str()).collect()
            }
            _ => Vec::new(),
        }
    }

    /// The note whose saved text this write copies: the editor is asked to
    /// save it first, so the copy is what the student sees.
    pub fn reads_text_of(&self) -> Option<&str> {
        match self {
            Self::CreateNote(params) => params.copy_from.as_ref().map(|copy| copy.note_id.as_str()),
            _ => None,
        }
    }

    #[cfg(test)]
    pub async fn run(self, store: Store) -> Result<Value, Value> {
        self.run_leased(store, Lease::default())
            .await
            .expect("no note is held without a lease")
    }

    /// Commit natively, or `None` when the editor holds the note whose text
    /// this changes. The lease stays locked from that check to the commit,
    /// so the editor cannot open the note in between.
    pub async fn run_leased(self, store: Store, lease: Lease) -> Option<Result<Value, Value>> {
        self.commit(store, lease, None).await
    }

    pub async fn commit(
        self,
        store: Store,
        lease: Lease,
        run_id: Option<String>,
    ) -> Option<Result<Value, Value>> {
        let mut parsed = match self.parse() {
            Ok(parsed) => parsed,
            Err(error) => return Some(Err(error)),
        };
        if let Self::MergeNotes(_, title) = &self {
            parsed["untitled"] = Value::String(title.clone());
        }
        tokio::task::spawn_blocking(move || {
            let sources = self.editor_sources();
            let guard = (!sources.is_empty()).then(|| {
                lease
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
            });
            if let Some(holder) = &guard {
                if holder.as_deref().is_some_and(|id| sources.contains(&id)) {
                    return None;
                }
            }
            let run = run_id.as_deref();
            Some(match self {
                Self::CreateTask(_) => task_writes::create(&store, parsed),
                Self::UpdateTask(_) => task_writes::update(&store, parsed),
                Self::CompleteTask(_) => task_writes::complete(&store, parsed),
                Self::LinkTaskNote(_) => task_writes::link(&store, parsed),
                Self::TrashNotes(_) => filing::trash(&store, parsed, true),
                Self::RestoreNotes(_) => filing::trash(&store, parsed, false),
                Self::ArchiveNotes(_) => filing::archive(&store, run, parsed),
                Self::ManageTags(_) => filing::tags(&store, run, parsed),
                Self::CreateCourse(_) => filing::course(&store, parsed),
                Self::Organize(_) => filing::organize(&store, run, parsed),
                Self::CreateNote(_) => note_writes::create(&store, parsed),
                Self::UpdateNote(_) => note_writes::update(&store, run, parsed),
                Self::LinkMentions(..) => batch::links(&store, run, parsed),
                Self::MergeNotes(..) => batch::merge(&store, run, parsed),
            })
        })
        .await
        .unwrap_or_else(|_| Some(Err(failure("internal_error", "Native write failed"))))
    }
}
