//! Store-backed MCP writes: tasks and organisation, the ones that touch no
//! note's text, so they need nothing from the editor (`docs/m3-coediting.md` §7). Each reads its
//! arguments as the handler's schema does, then commits in one transaction;
//! the store's change notice refreshes the window's views, as for the app's
//! own commands.
use serde_json::Value;

use super::{failure, filing, task_writes, WRITE_TIMEOUT};
use crate::db::Store;
use crate::mcp::tools::{
    ArchiveNotesParams, CompleteTaskParams, CreateCourseParams, CreateTaskParams,
    LinkTaskNoteParams, ManageTagsParams, OrganizeParams, UpdateTaskParams, VersionedNotesParams,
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
}

impl Write {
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
        }
    }

    pub async fn run(self, store: Store) -> Result<Value, Value> {
        let parsed = self.parse()?;
        let execute: fn(&Store, Value) -> Result<Value, Value> = match self {
            Self::CreateTask(_) => task_writes::create,
            Self::UpdateTask(_) => task_writes::update,
            Self::CompleteTask(_) => task_writes::complete,
            Self::LinkTaskNote(_) => task_writes::link,
            Self::TrashNotes(_) => |store, parsed| filing::trash(store, parsed, true),
            Self::RestoreNotes(_) => |store, parsed| filing::trash(store, parsed, false),
            Self::ArchiveNotes(_) => filing::archive,
            Self::ManageTags(_) => filing::tags,
            Self::CreateCourse(_) => filing::course,
            Self::Organize(_) => filing::organize,
        };
        tokio::task::spawn_blocking(move || execute(&store, parsed))
            .await
            .map_err(|_| failure("internal_error", "Native write failed"))?
    }
}
