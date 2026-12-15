/**
 * SQLite-backed library store, via the Rust side.
 *
 * Every method is a thin `invoke` into a `library_*` Tauri command; the schema,
 * migrations, FTS5 index, and WAL crash-safety all live in `src-tauri/store/src/db/`.
 * Keeping this file dumb is the point — if a query needs to be clever, the
 * cleverness belongs in SQL where it can use the indexes.
 */
import { listen } from '@tauri-apps/api/event';
import type { LibraryChange } from './wire.generated';
import { invoke } from '../ipc';
import type {
  Attachment,
  Asset,
  Backlink,
  LibraryGraph,
  UnlinkedMention,
  Course,
  CourseTerm,
  JournalEntry,
  Library,
  Note,
  NoteMatch,
  NoteSummary,
  NoteTemplate,
  PendingRecovery,
  SavedSearch,
  Section,
  Snapshot,
  SnapshotCause,
  Tag,
  Task,
  TaskNoteLink,
} from '@/lib/schema';
import type {
  ImportedNoteRef,
  LibraryAdapter,
  NoteQuery,
  NoteText,
  NoteTitle,
  SnapshotRetentionPolicy,
  TaskQuery,
} from './LibraryAdapter';

export const tauriLibraryAdapter: LibraryAdapter = {
  init: () => invoke('library_init'),
  watchChanges: (receive) =>
    listen<LibraryChange>('library-change', ({ payload }) => receive(payload)),
  organizationCommand: (command) => invoke('library_organization_command', { command }),
  taskCommand: (command) => invoke('library_task_command', { command }),
  claimReminders: () => invoke('library_claim_reminders'),
  relatedSimilarity: (texts) => invoke('related_similarity', { texts }),
  pendingPdfs: () => invoke('pdf_index_pending'),
  indexPdf: (attachmentId, assetId) =>
    invoke('pdf_index_attachment', { attachmentId, assetId }),

  listCourses: () => invoke('library_list_courses'),
  upsertCourse: (course: Course) => invoke('library_upsert_course', { course }),
  deleteCourse: (courseId: string) => invoke('library_delete_course', { courseId }),

  listSections: (courseId: string) => invoke('library_list_sections', { courseId }),
  upsertSection: (section: Section) => invoke('library_upsert_section', { section }),
  deleteSection: (sectionId: string) => invoke('library_delete_section', { sectionId }),

  queryNotes: (query: NoteQuery): Promise<NoteSummary[]> =>
    invoke('library_query_notes', { query }),
  countNotes: (query: NoteQuery): Promise<number> =>
    invoke('library_count_notes', { query }),
  searchNotes: (query: NoteQuery): Promise<NoteMatch[]> =>
    invoke('library_search_notes', { query }),
  getNote: (noteId: string): Promise<Note | null> =>
    invoke('library_get_note', { noteId }),
  createNotes: (inputs): Promise<Note[]> => invoke('library_create_notes', { inputs }),
  upsertNote: (note: Note) => invoke('library_upsert_notes', { notes: [note] }),
  upsertNotes: (notes: Note[]) => invoke('library_upsert_notes', { notes }),
  findLectureNote: (lectureKey: string) =>
    invoke('library_find_lecture_note', { lectureKey }),
  resolveWikiTitle: (title: string) => invoke('library_resolve_wiki_title', { title }),
  listImportedNotes: (prefix: string): Promise<ImportedNoteRef[]> =>
    invoke('library_list_imported_notes', { prefix }),
  listNoteTitles: (): Promise<NoteTitle[]> => invoke('library_list_note_titles'),
  moveHistory: (requests) => invoke('library_move_history', { requests }),
  saveSteps: (change, cause) => invoke('library_save_steps', { change, cause }),
  journalSteps: (change) => invoke('journal_write_steps', { change }),
  editNote: (edit): Promise<Note | null> => invoke('library_edit_note', { edit }),
  reviewCommand: (command) => invoke('library_review_command', { command }),
  applyNoteBatch: (command, runId, editorId) =>
    invoke('library_apply_note_batch', { command, runId, editorId }),
  applyNoteSelection: (command) => invoke('library_apply_note_selection', { command }),
  purgeNote: (noteId: string) => invoke('library_purge_note', { noteId }),
  listBacklinks: (noteId: string): Promise<Backlink[]> =>
    invoke('library_list_backlinks', { noteId }),
  getGraph: ({ mentions }: { mentions: boolean }): Promise<LibraryGraph> =>
    invoke('library_graph', { mentions }),
  listUnlinkedMentions: (noteId: string): Promise<UnlinkedMention[]> =>
    invoke('library_list_unlinked_mentions', { noteId }),

  writeJournal: (entry: JournalEntry) => invoke('journal_write', { entry }),
  pendingRecoveries: (): Promise<PendingRecovery[]> => invoke('journal_pending'),
  recoverJournal: (offer): Promise<Note | null> => invoke('journal_recover', { offer }),
  discardJournal: (offer) => invoke('journal_discard', { offer }),

  listTags: (): Promise<Tag[]> => invoke('library_list_tags'),
  upsertTag: (tag: Tag) => invoke('library_upsert_tag', { tag }),
  deleteTag: (tagId: string) => invoke('library_delete_tag', { tagId }),
  mergeTags: (fromTagId: string, intoTagId: string) =>
    invoke('library_merge_tags', { fromTagId, intoTagId }),

  listSnapshots: (noteId: string): Promise<Omit<Snapshot, 'doc'>[]> =>
    invoke('library_list_snapshots', { noteId }),
  getSnapshot: (snapshotId: string): Promise<Snapshot | null> =>
    invoke('library_get_snapshot', { snapshotId }),
  createSnapshot: (
    noteId: string,
    cause: SnapshotCause,
    runId?: string,
  ): Promise<Snapshot> => invoke('library_create_snapshot', { noteId, cause, runId }),
  pruneSnapshots: (noteId: string, policy: SnapshotRetentionPolicy) =>
    invoke('library_prune_snapshots', {
      noteId,
      policy: { ...policy, forever: policy.forever ?? false },
    }),
  purgeTrash: (trashedBefore: string) => invoke('library_purge_trash', { trashedBefore }),

  listAttachments: (noteId: string): Promise<Attachment[]> =>
    invoke('library_list_attachments', { noteId }),
  saveAnnotations: (expected, updated) =>
    invoke('library_save_annotations', { expected, updated }),
  editTaskLink: (taskId, noteId, linked) =>
    invoke('library_edit_task_link', { taskId, noteId, linked }),
  upsertAttachment: (attachment: Attachment) =>
    invoke('library_upsert_attachment', { attachment }),
  replaceRecordingAsset: (previousId, replacementId) =>
    invoke('library_replace_recording_asset', { previousId, replacementId }),
  deleteAttachment: (attachmentId: string) =>
    invoke('library_delete_attachment', { attachmentId }),
  listAssets: (): Promise<Asset[]> => invoke('library_list_assets'),

  listSavedSearches: (): Promise<SavedSearch[]> => invoke('library_list_saved_searches'),
  upsertSavedSearch: (search: SavedSearch) =>
    invoke('library_upsert_saved_search', { search }),
  deleteSavedSearch: (searchId: string) =>
    invoke('library_delete_saved_search', { searchId }),

  listTasks: (query: TaskQuery): Promise<Task[]> =>
    invoke('library_list_tasks', { query }),
  getTask: (taskId: string): Promise<Task | null> =>
    invoke('library_get_task', { taskId }),
  searchTasks: (text: string, limit: number): Promise<Task[]> =>
    invoke('library_search_tasks', { text, limit }),
  upsertTask: (task: Task) => invoke('library_upsert_task', { task }),
  upsertTaskIfUnchanged: (task: Task, baseUpdatedAt: string) =>
    invoke('library_upsert_task_if_unchanged', { task, baseUpdatedAt }),
  trashTasks: (taskIds: string[]) => invoke('library_trash_tasks', { taskIds }),
  restoreTasks: (taskIds: string[]) => invoke('library_restore_tasks', { taskIds }),
  purgeTrashedTasks: (trashedBefore: string) =>
    invoke('library_purge_trashed_tasks', { trashedBefore }),
  listDueReminders: (): Promise<Task[]> => invoke('library_list_due_reminders'),
  listTaskNoteLinks: (): Promise<TaskNoteLink[]> =>
    invoke('library_list_task_note_links'),
  setTaskNoteLinks: (taskId: string, noteIds: string[]) =>
    invoke('library_set_task_note_links', { taskId, noteIds }),

  listNoteTexts: (courseId: string | null): Promise<NoteText[]> =>
    invoke('library_list_note_texts', { courseId }),
  listCourseTerms: (courseId: string | null): Promise<CourseTerm[]> =>
    invoke('library_list_course_terms', { courseId }),
  upsertCourseTerm: (term: CourseTerm) => invoke('library_upsert_course_term', { term }),
  deleteCourseTerm: (termId: string) => invoke('library_delete_course_term', { termId }),

  listTemplates: (): Promise<NoteTemplate[]> => invoke('library_list_templates'),
  upsertTemplate: (template: NoteTemplate) =>
    invoke('library_upsert_template', { template }),
  deleteTemplate: (templateId: string) =>
    invoke('library_delete_template', { templateId }),

  exportLibrary: (): Promise<Library> => invoke('library_export'),
  importLibrary: (library: Library, mode: 'replace' | 'merge') =>
    invoke('library_import', { library, mode }),
};
