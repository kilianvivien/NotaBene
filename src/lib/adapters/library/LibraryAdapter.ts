/**
 * Persistence boundary for the note library.
 *
 * App and editor code never talks to SQLite, Dexie, or `invoke` directly — it
 * talks to this interface. The desktop build backs it with the Rust/SQLite
 * store; a future web build can back it with Dexie/OPFS without any caller
 * changing (PRD §7.2).
 *
 * Every method is async even where an implementation could answer
 * synchronously, so swapping in a slower backend is never a signature change.
 */
import type {
  UndoRequest,
  UndoOutcome,
  EditorChange,
  EditorReceipt,
  NoteEdit,
  ReviewCommand,
  ReviewError,
  ReviewPlan,
  ReviewReceipt,
  NoteBatch,
  NoteBatchError,
  NewNote,
  NoteSelection,
  SelectionPlan,
  TaskCommand,
  TaskError,
  TaskPlan,
  LibraryChange,
  OrganizationCommand,
  OrganizationPlan,
} from './wire.generated';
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
  NoteDoc,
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

export type { NoteMatch };

export interface NoteSearchTerm {
  text: string;
  /** Match whole, consecutive words. Plain terms allow a prefix on the last word. */
  phrase: boolean;
}

export interface NoteTextExpression {
  /** Alternatives joined by OR, with every term in an alternative required. */
  groups: NoteSearchTerm[][];
  /** Exclusions apply to every alternative, or to all notes if there are none. */
  exclude: NoteSearchTerm[];
}

/** Parsed form of the search box. See `src/lib/search/query.ts`. */
export interface NoteQuery {
  pdfPages?: boolean;
  /** Free text for legacy callers, or the positive terms for snippets. */
  text?: string;
  /** The search box's parsed text, which takes precedence over `text`. */
  textExpression?: NoteTextExpression;
  courseId?: string | null;
  sectionId?: string | null;
  tagIds?: string[];
  /** `has:image`, `has:drawing`, `has:table`, `has:attachment`. */
  has?: ('image' | 'drawing' | 'table' | 'attachment')[];
  createdAfter?: string;
  createdBefore?: string;
  pinned?: boolean;
  /** Default `live`: archived and trashed notes stay out of ordinary views. */
  scope?: 'live' | 'archived' | 'trashed' | 'all';
  sort?: 'updated' | 'created' | 'title' | 'manual' | 'relevance';
  limit?: number;
  offset?: number;
  /**
   * How the words of `text` combine. `'all'` is the default and what a search
   * box wants — typing another word narrows the list. `'any'` is for retrieval,
   * where the words are a question rather than a filter and requiring all of
   * them returns nothing.
   */
  textMatch?: 'all' | 'any';
}

/** What the Tasks view, the inspector, and the agent's `list_tasks` all ask. */
export interface TaskQuery {
  /** Free text over title and details; empty means "no text constraint". */
  text?: string;
  status?: ('todo' | 'inProgress' | 'done')[];
  /** `null` asks for unfiled tasks, the way `NoteQuery.courseId` does. */
  courseId?: string | null;
  /** `null` asks for top-level tasks only — the list renders children nested. */
  parentId?: string | null;
  /** Tasks linked to this note, by either a manual link or an inline chip. */
  noteId?: string;
  dueBefore?: string;
  /** Default `live`: a task in Trash is not part of the workload. */
  scope?: 'live' | 'trashed' | 'all';
  sort?: 'due' | 'created' | 'updated' | 'priority' | 'manual';
  limit?: number;
  offset?: number;
}

/** One note's text, for harvesting a course's vocabulary. Never the document:
 * the harvest reads words, and the JSON is the expensive half of a row. */
export interface NoteText {
  id: string;
  title: string;
  plainText: string;
}

/** A note an importer wrote, as much as planning a re-import needs. */
export interface ImportedNoteRef {
  id: string;
  importKey: string;
  title: string;
  plainText: string;
  updatedAt: string;
  importedAt: string | null;
  trashedAt: string | null;
}

export interface NoteTitle {
  id: string;
  title: string;
}

export interface SnapshotRetentionPolicy {
  /** Snapshots newer than this many days are all retained. */
  keepAllDays: number;
  /** Older snapshots are thinned to one per hour until this age. */
  keepHourlyDays: number;
  /** Then one per day until this age. Older snapshots are kept weekly. */
  keepDailyDays: number;
  /** Disable pruning entirely. */
  forever?: boolean;
}

export type HistoryResult =
  | Exclude<UndoOutcome, { kind: 'applied' }>
  | { kind: 'applied'; note: Note; runId: string | null };

export type LectureReviewReceipt = Omit<ReviewReceipt, 'notes'> & {
  notes: { noteId: string; updatedAt: string; before: NoteDoc }[];
};
export type ReviewOutcome =
  | { Err: ReviewError }
  | {
      Ok: Omit<ReviewPlan, 'receipt' | 'notes' | 'create'> & {
        receipt: LectureReviewReceipt;
        notes: Note[];
        create: Task[];
      };
    };

export type NoteBatchOutcome = { Ok: Note | null } | { Err: NoteBatchError };
export type TaskOutcome = { Ok: TaskPlan } | { Err: TaskError };

export interface LibraryAdapter {
  watchChanges?(receive: (change: LibraryChange) => void): Promise<() => void>;
  organizationCommand(command: OrganizationCommand): Promise<OrganizationPlan>;
  taskCommand(command: TaskCommand): Promise<TaskOutcome>;
  claimReminders(): Promise<Task[]>;
  /** Open the store and run pending migrations. Safe to call more than once. */
  init(): Promise<void>;
  relatedSimilarity?(texts: string[]): Promise<number[]>;
  pendingPdfs?(): Promise<[string, string][]>;
  indexPdf?(attachmentId: string, assetId: string): Promise<void>;

  listCourses(): Promise<Course[]>;
  upsertCourse(course: Course): Promise<void>;
  deleteCourse(courseId: string): Promise<void>;

  listSections(courseId: string): Promise<Section[]>;
  upsertSection(section: Section): Promise<void>;
  deleteSection(sectionId: string): Promise<void>;

  /** Summaries only — the note list must never pay for full documents. */
  queryNotes(query: NoteQuery): Promise<NoteSummary[]>;
  /** Count the same filtered query without its limit or offset. */
  countNotes(query: NoteQuery): Promise<number>;
  /**
   * The same query, ranked and scored, ordered by relevance alone — pinning is
   * ignored, because pinning says "keep this handy", not "this answers the
   * question". A ranked search requires text or an expression. Exclusion-only
   * searches return a score of zero.
   */
  searchNotes(query: NoteQuery): Promise<NoteMatch[]>;
  getNote(noteId: string): Promise<Note | null>;
  /** Create only. An existing id fails the whole chunk. */
  createNotes(inputs: NewNote[]): Promise<Note[]>;
  upsertNote(note: Note): Promise<void>;
  /**
   * Write a batch of notes atomically.
   *
   * Not a convenience over `upsertNote`: the notes in a batch may link to one
   * another, and writing them together is what lets those links resolve in
   * both directions whatever order they arrive in. One transaction also means
   * a bad note rolls the batch back rather than leaving a half-imported
   * library nobody can tell the shape of.
   */
  upsertNotes(notes: Note[]): Promise<void>;
  /**
   * The note a bare `[[Title]]` points at, or null.
   *
   * Shares its lookup with the backlink index, so a link never navigates
   * somewhere the inspector does not list as a backlink. Case-insensitive,
   * first match wins — duplicate titles are resolved before writing, not here.
   */
  resolveWikiTitle(title: string): Promise<string | null>;
  /** The live note holding `lectureKey` (`{meetingId}:{YYYY-MM-DD}`), the most
   * recently edited when there are several; `null` when there is none. */
  findLectureNote(lectureKey: string): Promise<string | null>;
  /**
   * Notes whose `importKey` starts with `prefix` — one source's worth, such as
   * `obsidian:`. Trashed notes included; newest import first.
   */
  listImportedNotes(prefix: string): Promise<ImportedNoteRef[]>;
  /** Every note's title, trashed included, as `resolveWikiTitle` sees them. */
  listNoteTitles(): Promise<NoteTitle[]>;
  /** Atomic optimistic write for interactive/editor and MCP updates. */
  moveHistory(requests: UndoRequest[]): Promise<HistoryResult[]>;
  editNote(edit: NoteEdit): Promise<Note | null>;
  saveSteps(
    change: EditorChange,
    cause: 'session' | 'auto' | null,
  ): Promise<EditorReceipt | null>;
  journalSteps(change: EditorChange): Promise<boolean>;
  reviewCommand(command: ReviewCommand): Promise<ReviewOutcome>;
  applyNoteBatch(
    command: NoteBatch,
    runId: string | null,
    editorId: string | null,
  ): Promise<NoteBatchOutcome>;
  applyNoteSelection(command: NoteSelection): Promise<SelectionPlan>;
  purgeNote(noteId: string): Promise<void>;
  /** Notes whose id-backed wiki links point at this note. */
  listBacklinks(noteId: string): Promise<Backlink[]>;
  /**
   * Every live note and every resolved link between two of them, in one read.
   * `mentions` adds the unlinked mentions as edges — opt-in, because it is the
   * half that reads every note's text.
   */
  getGraph(options: { mentions: boolean }): Promise<LibraryGraph>;
  /**
   * Live notes that name this one by title without linking to it. Whole
   * title, whole words, case-insensitive; titles under four characters and
   * duplicate titles another note holds first return nothing.
   */
  listUnlinkedMentions(noteId: string): Promise<UnlinkedMention[]>;

  /**
   * Crash recovery. The editor writes in-flight state here on every keystroke
   * batch, well ahead of the debounced save; `upsertNote` retires the row in
   * the same transaction as the save it supersedes.
   */
  writeJournal(entry: JournalEntry): Promise<void>;
  /** Journal rows newer than the note they belong to — offered back at launch. */
  pendingRecoveries(): Promise<PendingRecovery[]>;
  recoverJournal(offer: PendingRecovery): Promise<Note | null>;
  discardJournal(offer: PendingRecovery): Promise<boolean>;

  listTags(): Promise<Tag[]>;
  upsertTag(tag: Tag): Promise<void>;
  deleteTag(tagId: string): Promise<void>;
  /** Rewrites every note referencing `fromTagId` to point at `intoTagId`. */
  mergeTags(fromTagId: string, intoTagId: string): Promise<void>;

  listSnapshots(noteId: string): Promise<Omit<Snapshot, 'doc'>[]>;
  getSnapshot(snapshotId: string): Promise<Snapshot | null>;
  createSnapshot(noteId: string, cause: SnapshotCause, runId?: string): Promise<Snapshot>;
  /** Applies the retention policy (hourly → daily → weekly thinning). */
  pruneSnapshots(noteId: string, policy: SnapshotRetentionPolicy): Promise<void>;

  /** Permanently remove every trashed note older than the ISO cutoff. */
  purgeTrash(trashedBefore: string): Promise<number>;

  listAttachments(noteId: string): Promise<Attachment[]>;
  saveAnnotations(expected: Attachment, updated: Attachment): Promise<boolean>;
  editTaskLink(taskId: string, noteId: string, linked: boolean): Promise<string[]>;
  upsertAttachment(attachment: Attachment): Promise<void>;
  /** Repoint every copy of a recording together, including copies in Trash. */
  replaceRecordingAsset?(previousId: string, replacementId: string): Promise<void>;
  deleteAttachment(attachmentId: string): Promise<void>;
  /** Asset rows only; bytes live behind `AssetAdapter`. */
  listAssets(): Promise<Asset[]>;

  listSavedSearches(): Promise<SavedSearch[]>;
  upsertSavedSearch(search: SavedSearch): Promise<void>;
  deleteSavedSearch(searchId: string): Promise<void>;

  listTasks(query: TaskQuery): Promise<Task[]>;
  getTask(taskId: string): Promise<Task | null>;
  /** Ranked free-text search, for the title bar's command search. */
  searchTasks(text: string, limit: number): Promise<Task[]>;
  upsertTask(task: Task): Promise<void>;
  /** Atomic optimistic write, for editor and MCP updates. */
  upsertTaskIfUnchanged(task: Task, baseUpdatedAt: string): Promise<boolean>;
  /** Soft delete, cascading to subtasks. Hard removal is `purgeTrashedTasks`. */
  trashTasks(taskIds: string[]): Promise<void>;
  restoreTasks(taskIds: string[]): Promise<void>;
  purgeTrashedTasks(trashedBefore: string): Promise<number>;
  /**
   * Tasks whose reminder has come due and has not been delivered. The sweep on
   * launch is the same query as the sweep thirty seconds later, which is what
   * makes a reminder missed while the app was closed arrive exactly once.
   */
  listDueReminders(): Promise<Task[]>;
  listTaskNoteLinks(): Promise<TaskNoteLink[]>;
  /** Replaces one task's `manual` links; inline `mention` rows are untouched. */
  setTaskNoteLinks(taskId: string, noteIds: string[]): Promise<void>;

  /**
   * The text of a course's notes, newest first, for the vocabulary harvest.
   * Trashed notes are left out and archived ones kept: an archived lecture is
   * still the course's vocabulary. `null` reads every note in the library.
   */
  listNoteTexts(courseId: string | null): Promise<NoteText[]>;
  /** One course's curated vocabulary, or every course's when `null`. */
  listCourseTerms(courseId: string | null): Promise<CourseTerm[]>;
  /** Replaces a row with the same id *or* the same course and spelling. */
  upsertCourseTerm(term: CourseTerm): Promise<void>;
  deleteCourseTerm(termId: string): Promise<void>;

  listTemplates(): Promise<NoteTemplate[]>;
  upsertTemplate(template: NoteTemplate): Promise<void>;
  deleteTemplate(templateId: string): Promise<void>;

  /** Whole-library read for backup/export. Never includes secrets. */
  exportLibrary(): Promise<Library>;
  /** Replace or merge a validated library. Callers must have run
   * `safeImportLibrary` first — this method trusts its input. */
  importLibrary(library: Library, mode: 'replace' | 'merge'): Promise<void>;
}
