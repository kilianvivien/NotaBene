/**
 * In-memory library store.
 *
 * Two jobs: it is the store unit tests run against, and it is what backs
 * `pnpm dev` in a plain browser so UI work does not require a Tauri build. It
 * implements the full contract — including query filtering and snapshot
 * ordering — so a test passing here means the interface is honoured, not that
 * the fake was lenient. It is deliberately *not* persistent; the desktop build
 * uses `tauriLibraryAdapter`.
 */
import { taskSearchWeights } from '@/lib/core';
import {
  createNote,
  TaskSchema,
  AttachmentSchema,
  NoteTemplateSchema,
  CourseTermSchema,
  CourseSchema,
  SectionSchema,
  TagSchema,
  emptyLibrary,
  newId,
  type Attachment,
  type Asset,
  type Backlink,
  type Course,
  type CourseTerm,
  type GraphEdge,
  type JournalEntry,
  type Library,
  type LibraryGraph,
  type Note,
  type NoteSummary,
  type NoteTemplate,
  type PendingRecovery,
  type SavedSearch,
  type Section,
  type Snapshot,
  type SnapshotCause,
  type Tag,
  type Task,
  type TaskNoteLink,
  type UnlinkedMention,
} from '@/lib/schema';
import {
  recordPlanJson,
  taskBatchPlanJson,
  runReadsJson,
  runRecordJson,
  runWatchJson,
  taskRemindersJson,
  editTaskLinksJson,
  buildNotesJson,
  noteSelectionPlanJson,
  lectureReviewPlanJson,
  NoteUndo,
  editorStepsJson,
  journalDecisionJson,
  noteEditPlanJson,
  noteBatchPlanJson,
  taskPlanJson,
  organizationPlanJson,
} from '@/lib/core';
import type {
  UndoRequest,
  EditorChange,
  EditorReceipt,
  ReviewCommand,
  NoteEdit,
  NoteBatch,
  NoteBatchError,
  NewNote,
  NoteSelection,
  SelectionPlan,
  RecordCommand,
  RecordResult,
  TaskBatch,
  TaskBatchPlan,
  TaskCommand,
  OrganizationCommand,
  OrganizationPlan,
} from './wire.generated';
import type { NoteBatchOutcome, ReviewOutcome, TaskOutcome } from './LibraryAdapter';
import { flattenDoc, docHasFeature } from '@/lib/notes/docText';
import { retainedSnapshotIds } from '@/lib/history/retention';
import { fold } from '@/lib/search/fold';
import {
  findMention,
  isMentionableTitle,
  mentionScanner,
  mentionSnippet,
} from '@/lib/graph/mentions';
import { bm25Rank, compileNoteText, type RankedFields } from './memoryRanking';
import type {
  HistoryResult,
  ImportedNoteRef,
  LibraryAdapter,
  NoteMatch,
  NoteQuery,
  NoteSearchTerm,
  NoteText,
  NoteTextExpression,
  NoteTitle,
  RunJournal,
  RunMade,
  RunSeen,
  RunUndoResult,
  SnapshotRetentionPolicy,
  TaskQuery,
} from './LibraryAdapter';

function clone<T>(value: T): T {
  return structuredClone(value);
}

function snippetFor(note: Note): string {
  return note.plainText.slice(0, 200);
}

function highlightedSnippet(note: Note, text: string): string {
  const terms = text.trim().split(/\s+/).filter(Boolean);
  const folded = fold(note.plainText);
  const first = terms.map(fold).find((term) => folded.includes(term));
  if (!first) return snippetFor(note);
  const start = Math.max(0, folded.indexOf(first) - 55);
  const raw = note.plainText.slice(start, start + 200);
  const index = fold(raw).indexOf(first);
  if (index < 0) return raw;
  return `${start > 0 ? '… ' : ''}${raw.slice(0, index)}<mark>${raw.slice(index, index + first.length)}</mark>${raw.slice(index + first.length)}`;
}

function toSummary(note: Note, text?: string): NoteSummary {
  const { doc: _doc, plainText: _plainText, ...rest } = note;
  return {
    ...clone(rest),
    snippet: text ? highlightedSnippet(note, text) : snippetFor(note),
  };
}

function noteTextExpression(query: NoteQuery): NoteTextExpression | undefined {
  if (query.textExpression) return query.textExpression;
  const text = query.text?.trim();
  if (!text) return undefined;
  // Retrieval supplies literal keywords. Give it the same matcher without
  // treating any of those words as search-box syntax.
  const terms = text.split(/\s+/).map((word) => ({ text: word, phrase: false }));
  return {
    groups: query.textMatch === 'any' ? terms.map((term) => [term]) : [terms],
    exclude: [],
  };
}

function wikiTargets(note: Note): { noteId: string | null; title: string }[] {
  const targets: { noteId: string | null; title: string }[] = [];
  function visit(node: Note['doc'] | NonNullable<Note['doc']['content']>[number]) {
    if (node.type === 'wikiLink') {
      const title = typeof node.attrs?.title === 'string' ? node.attrs.title.trim() : '';
      if (title) {
        targets.push({
          noteId: typeof node.attrs?.noteId === 'string' ? node.attrs.noteId : null,
          title,
        });
      }
    }
    node.content?.forEach(visit);
  }
  visit(note.doc);
  return targets;
}

/** Task ids an inline chip in this document points at, in document order. */
function taskRefIds(note: Note): string[] {
  const found: string[] = [];
  function visit(node: Note['doc'] | NonNullable<Note['doc']['content']>[number]) {
    if (node.type === 'taskRef') {
      const taskId = typeof node.attrs?.taskId === 'string' ? node.attrs.taskId : '';
      if (taskId && !found.includes(taskId)) found.push(taskId);
    }
    node.content?.forEach(visit);
  }
  visit(note.doc);
  return found;
}

// Pad the three task fields to the five slots in the memory ranker.
const TASK_BM25_WEIGHTS = [...taskSearchWeights, 0, 0] as const;

// SQLite NOCASE folds only ASCII letters. Compare Unicode scalars in UTF-8 order.
function compareTitles(left: string, right: string) {
  const foldAscii = (s: string) =>
    Array.from(s.replace(/[A-Z]/g, (c) => c.toLowerCase()));
  const a = foldAscii(left);
  const b = foldAscii(right);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const diff = a[i]!.codePointAt(0)! - b[i]!.codePointAt(0)!;
    if (diff) return diff;
  }
  return a.length - b.length;
}

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2, none: 3 } as const;

/** Nulls last, so a task with no due date does not lead the list. */
function byDueDate(a: Task, b: Task): number {
  if (a.dueAt !== b.dueAt) {
    if (!a.dueAt) return 1;
    if (!b.dueAt) return -1;
    return a.dueAt.localeCompare(b.dueAt);
  }
  return 0;
}

type EditPlan = { note: Note; cause: SnapshotCause | null; runId: string | null };

class MemoryLibraryAdapter implements LibraryAdapter {
  private library: Library = emptyLibrary();
  private attachments: Attachment[] = [];
  private history = new NoteUndo();
  private journal = new Map<string, JournalEntry>();

  async init(): Promise<void> {}

  // -- courses & sections --------------------------------------------------

  async organizationCommand(command: OrganizationCommand): Promise<OrganizationPlan> {
    const { courses, sections, tags } = this.library;
    const plan: OrganizationPlan = JSON.parse(
      organizationPlanJson(
        JSON.stringify([command, courses, sections, tags]),
        new Date().toISOString(),
      ),
    );
    const coursesToSave = plan.courses.map((course) => CourseSchema.parse(course));
    for (const course of coursesToSave) this.putCourse(course);
    for (const section of plan.sections)
      await this.upsertSection(SectionSchema.parse(section));
    for (const tag of plan.tags) await this.upsertTag(TagSchema.parse(tag));
    return plan;
  }

  async listCourses(): Promise<Course[]> {
    return clone(this.library.courses).sort((a, b) => a.order - b.order);
  }

  async upsertCourse(course: Course): Promise<void> {
    this.putCourse(course);
  }

  private putCourse(course: Course) {
    const index = this.library.courses.findIndex((entry) => entry.id === course.id);
    if (index >= 0) this.library.courses[index] = clone(course);
    else this.library.courses.push(clone(course));
  }

  async deleteCourse(courseId: string): Promise<void> {
    this.library.courses = this.library.courses.filter((entry) => entry.id !== courseId);
    this.library.sections = this.library.sections.filter(
      (entry) => entry.courseId !== courseId,
    );
    // Notes survive their course — they fall back to the inbox rather than
    // vanishing with it.
    for (const note of this.library.notes) {
      if (note.courseId === courseId) {
        note.courseId = null;
        note.sectionId = null;
      }
    }
    // So do tasks: an assignment outlives the course it was set for.
    for (const task of this.library.tasks) {
      if (task.courseId === courseId) task.courseId = null;
    }
    this.library.templates = this.library.templates.filter(
      (template) => template.courseId !== courseId,
    );
    // A word list does not: it means nothing without its course.
    this.library.courseTerms = this.library.courseTerms.filter(
      (entry) => entry.courseId !== courseId,
    );
  }

  async listSections(courseId: string): Promise<Section[]> {
    return clone(this.library.sections)
      .filter((entry) => entry.courseId === courseId)
      .sort((a, b) => a.order - b.order);
  }

  async upsertSection(section: Section): Promise<void> {
    const index = this.library.sections.findIndex((entry) => entry.id === section.id);
    if (index >= 0) this.library.sections[index] = clone(section);
    else this.library.sections.push(clone(section));
  }

  async deleteSection(sectionId: string): Promise<void> {
    this.library.sections = this.library.sections.filter(
      (entry) => entry.id !== sectionId,
    );
    for (const note of this.library.notes) {
      if (note.sectionId === sectionId) note.sectionId = null;
    }
  }

  // -- notes ---------------------------------------------------------------

  /** The five columns `notes_fts` indexes, in schema order. */
  private indexedFields(note: Note): RankedFields {
    const course = this.library.courses.find((entry) => entry.id === note.courseId);
    const tagText = this.library.tags
      .filter((entry) => note.tagIds.includes(entry.id))
      .map((entry) => `${entry.namespace ? `${entry.namespace}:` : ''}${entry.name}`)
      .join(' ');
    const attachmentText = this.attachments
      .filter((entry) => entry.noteId === note.id)
      .map((entry) => entry.name)
      .join(' ');
    // Schema order — title, plainText, tags, course, attachments — because the
    // weights are positional. Course and tags were the wrong way round here,
    // which quietly gave course a tag's weight and tags a course's.
    return [note.title, note.plainText, tagText, course?.name ?? '', attachmentText];
  }

  /** Everything a query constrains except the free text. */
  private matchesFilters(note: Note, query: NoteQuery): boolean {
    const scope = query.scope ?? 'live';
    if (scope === 'live' && (note.archived || note.trashedAt)) return false;
    if (scope === 'archived' && (!note.archived || note.trashedAt)) return false;
    if (scope === 'trashed' && !note.trashedAt) return false;
    if (query.courseId !== undefined && note.courseId !== query.courseId) return false;
    if (query.sectionId !== undefined && note.sectionId !== query.sectionId) return false;
    if (query.pinned !== undefined && note.pinned !== query.pinned) return false;
    if (query.tagIds?.length && !query.tagIds.every((id) => note.tagIds.includes(id))) {
      return false;
    }
    if (query.createdAfter && note.createdAt < query.createdAfter) return false;
    if (query.createdBefore && note.createdAt > query.createdBefore) return false;
    if (query.has?.length) {
      const satisfied = query.has.every((feature) =>
        feature === 'attachment'
          ? this.attachments.some((entry) => entry.noteId === note.id)
          : docHasFeature(note.doc, feature),
      );
      if (!satisfied) return false;
    }
    return true;
  }

  private matchNotes(
    query: NoteQuery,
    expression: NoteTextExpression | undefined,
    rank: boolean,
  ) {
    const candidates = this.library.notes.filter((note) =>
      this.matchesFilters(note, query),
    );
    if (!expression) return { rows: candidates, scores: null, matches: null };

    const docs = candidates.map((note) => ({
      id: note.id,
      fields: this.indexedFields(note),
    }));
    const matchText = compileNoteText(expression);
    const matches = new Map<string, NoteSearchTerm[]>();
    for (const { id, fields } of docs) {
      const matched = matchText(fields);
      if (matched) matches.set(id, matched);
    }
    const terms = expression.groups.flat();
    return {
      rows: candidates.filter(({ id }) => matches.has(id)),
      scores: rank && terms.length ? bm25Rank(docs, terms, undefined, matches) : null,
      matches,
    };
  }

  async queryNotes(query: NoteQuery): Promise<NoteSummary[]> {
    const expression = noteTextExpression(query);
    const sort = query.sort ?? 'updated';
    const { rows, scores, matches } = this.matchNotes(
      query,
      expression,
      sort === 'relevance',
    );
    rows.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const idOrder = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      switch (sort) {
        case 'created':
          return b.createdAt.localeCompare(a.createdAt) || idOrder;
        case 'title':
          return compareTitles(a.title, b.title) || idOrder;
        case 'manual':
          return a.order - b.order || b.updatedAt.localeCompare(a.updatedAt) || idOrder;
        case 'relevance':
          if (scores) return (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0) || idOrder;
      }
      return b.updatedAt.localeCompare(a.updatedAt) || idOrder;
    });

    const offset = query.offset ?? 0;
    const limit = query.limit ?? 200;
    return rows.slice(offset, offset + limit).map((note) => {
      const text = matches
        ?.get(note.id)
        ?.map((term) => term.text)
        .join(' ');
      return toSummary(note, text);
    });
  }

  async countNotes(query: NoteQuery): Promise<number> {
    return this.matchNotes(query, noteTextExpression(query), false).rows.length;
  }

  async searchNotes(query: NoteQuery): Promise<NoteMatch[]> {
    const expression = noteTextExpression(query);
    if (
      !expression ||
      (!expression.groups.some((group) => group.length > 0) && !expression.exclude.length)
    ) {
      // Same refusal as the SQL path: a ranked search with nothing to rank
      // would return the whole library in arbitrary order.
      throw new Error('SEARCH_REQUIRES_TEXT: a ranked search needs something to rank');
    }

    const { rows, scores } = this.matchNotes(query, expression, true);
    // Pinning stays out of ranked searches. Exclusion-only matches have no score.
    rows.sort((a, b) =>
      scores
        ? (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0)
        : b.updatedAt.localeCompare(a.updatedAt),
    );

    const offset = query.offset ?? 0;
    const limit = query.limit ?? 200;
    return rows.slice(offset, offset + limit).map((note) => ({
      note: toSummary(note),
      score: scores?.get(note.id) ?? 0,
    }));
  }

  async getNote(noteId: string): Promise<Note | null> {
    const note = this.library.notes.find((entry) => entry.id === noteId);
    return note ? clone(note) : null;
  }

  async upsertNote(note: Note): Promise<void> {
    this.storeNote({ ...note, plainText: flattenDoc(note.doc) });
  }

  private storeNote(note: Note): void {
    const stored = clone(note);
    const index = this.library.notes.findIndex((entry) => entry.id === note.id);
    if (index >= 0) this.library.notes[index] = stored;
    else this.library.notes.push(stored);
    // Inline task chips are derived from the document, exactly as the SQLite
    // adapter derives them inside the same write transaction.
    this.rebuildTaskMentions(stored);
    // The note reached the store, so any journalled in-flight copy is stale —
    // the SQLite adapter does this inside the write transaction.
    this.journal.delete(note.id);
  }

  /**
   * The batch write, in memory.
   *
   * Deliberately a loop over the single write rather than something faster.
   * The SQLite adapter's version is one transaction because it has to be —
   * cross-references resolve as each note lands — and this one exists so the
   * command layer has the same shape to call. Making it clever here is how the
   * memory adapter becomes a fast path that hides an N+1 in the real one.
   */
  async upsertNotes(notes: Note[]): Promise<void> {
    for (const note of notes) {
      await this.upsertNote(note);
    }
  }

  async findLectureNote(lectureKey: string): Promise<string | null> {
    return (
      this.library.notes
        .filter((note) => note.lectureKey === lectureKey && !note.trashedAt)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.id ?? null
    );
  }

  async resolveWikiTitle(title: string): Promise<string | null> {
    const wanted = fold(title.trim());
    if (!wanted) return null;
    // Case-insensitive, first match wins, trashed notes included — the same
    // three choices the SQLite query makes, so a link resolves identically on
    // both adapters.
    return this.library.notes.find((note) => fold(note.title) === wanted)?.id ?? null;
  }

  async listImportedNotes(prefix: string): Promise<ImportedNoteRef[]> {
    return this.library.notes
      .filter((note) => note.importKey?.startsWith(prefix))
      .sort((a, b) => (b.importedAt ?? '').localeCompare(a.importedAt ?? ''))
      .map((note) => ({
        id: note.id,
        importKey: note.importKey!,
        title: note.title,
        plainText: note.plainText,
        updatedAt: note.updatedAt,
        importedAt: note.importedAt,
        trashedAt: note.trashedAt,
      }));
  }

  async listNoteTitles(): Promise<NoteTitle[]> {
    return this.library.notes.map((note) => ({ id: note.id, title: note.title }));
  }

  /** `agent` marks an agent's edit: the student's ⌘Z stops there. */
  private recordEdit(
    before: Note,
    after: Note,
    runId: string | null = null,
    agent = false,
  ) {
    this.history.record(JSON.stringify(before), JSON.stringify(after), runId, agent);
  }

  async moveHistory(requests: UndoRequest[]): Promise<HistoryResult[]> {
    const current = requests.map(
      (r) => this.library.notes.find((n) => n.id === r.noteId) ?? null,
    );
    const results: HistoryResult[] = JSON.parse(
      this.history.travel(
        JSON.stringify(requests),
        JSON.stringify(current),
        new Date().toISOString(),
      ),
    );
    for (const [index, result] of results.entries()) {
      if (result.kind === 'applied')
        this.commitEdit(
          current[index]!,
          { note: result.note, cause: 'restore', runId: null },
          false,
        );
    }
    return results;
  }

  private manualLinks(taskId: string) {
    return {
      taskId,
      noteIds: this.library.taskNoteLinks
        .filter((link) => link.taskId === taskId && link.origin === 'manual')
        .map((link) => link.noteId),
    };
  }

  async observeRun(
    runId: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<RunSeen> {
    const watch: {
      notes: string[];
      task: string | null;
      links: boolean;
      tags: boolean;
      courses: boolean;
      sections: string | null;
    } = JSON.parse(runWatchJson(tool, JSON.stringify(args)));
    return clone({
      notes: watch.notes.flatMap((id) => {
        const note = this.library.notes.find((n) => n.id === id);
        if (!note) return [];
        const [first] = this.library.snapshots
          .filter((s) => s.noteId === id && s.runId === runId)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const { doc: _doc, plainText: _text, ...rest } = note;
        return [{ ...rest, noteId: id, snapshotId: first?.id ?? null }];
      }),
      tasks: watch.task
        ? this.library.tasks.filter(
            (t) => t.id === watch.task || t.parentId === watch.task,
          )
        : [],
      links: watch.task && watch.links ? [this.manualLinks(watch.task)] : [],
      tags: watch.tags ? this.library.tags : [],
      courses: watch.courses ? this.library.courses : [],
      sections: this.library.sections.filter((s) => s.courseId === watch.sections),
    }) as RunSeen;
  }

  async recordRun(
    runId: string,
    tool: string,
    args: Record<string, unknown>,
    before: RunSeen,
    made: RunMade | null,
    journal: RunJournal,
  ): Promise<RunJournal> {
    return JSON.parse(
      runRecordJson(
        JSON.stringify(journal),
        tool,
        JSON.stringify(before),
        JSON.stringify(await this.observeRun(runId, tool, args)),
        JSON.stringify(made),
      ),
    );
  }

  async undoRun(
    runId: string,
    journal: RunJournal,
    held: Record<string, string>,
  ): Promise<RunUndoResult> {
    const reads: Record<'notes' | 'versions' | 'tasks' | 'linkedNotes', string[]> =
      JSON.parse(runReadsJson(JSON.stringify(journal)));
    const lib = this.library;
    const now = new Date().toISOString();
    const state = {
      notes: lib.notes.filter((n) => reads.notes.includes(n.id)),
      versions: lib.snapshots
        .filter((s) => reads.versions.includes(s.id))
        .map((s) => ({
          ...s,
          last: lib.snapshots
            .filter((o) => o.noteId === s.noteId && o.runId === runId)
            .map((o) => o.createdAt)
            .sort()
            .at(-1),
        })),
      tasks: lib.tasks.filter((t) => reads.tasks.includes(t.id)),
      links: reads.tasks.map((id) => this.manualLinks(id)),
      linkedNotes: reads.linkedNotes.filter((id) => lib.notes.some((n) => n.id === id)),
      courses: lib.courses,
      sections: lib.sections,
      tags: lib.tags,
      uses: [...lib.notes, ...lib.tasks].flatMap((row) =>
        [row.courseId, 'sectionId' in row ? row.sectionId : null, ...row.tagIds]
          .filter((id) => id !== null)
          .map((container) => ({ container, by: row.id })),
      ),
    };
    const decision:
      | { Refused: { why: 'changed' | 'noVersion'; notes: string[] } }
      | {
          Undo: Record<'notes' | 'archived', Note[]> &
            Record<
              | 'trash'
              | 'untrash'
              | 'trashTasks'
              | 'deleteTags'
              | 'deleteSections'
              | 'deleteCourses',
              string[]
            > & {
              tasks: Task[];
              links: { taskId: string; noteIds: string[] }[];
              tags: Tag[];
              restored: Extract<RunUndoResult, { kind: 'undone' }>['restored'];
              kept: Extract<RunUndoResult, { kind: 'undone' }>['kept'];
            };
        } = JSON.parse(
      this.history.undoRun(
        runId,
        JSON.stringify(journal),
        JSON.stringify(held),
        JSON.stringify(state),
        now,
      ),
    );
    if ('Refused' in decision) return { kind: 'refused', ...decision.Refused };
    const plan = decision.Undo;
    const tasks = new Map(plan.tasks.map((row) => [row.id, TaskSchema.parse(row)]));
    // No await from here: the change is published whole.
    for (const note of plan.notes)
      this.commitEdit(
        lib.notes.find((n) => n.id === note.id)!,
        { note, cause: 'restore', runId: null },
        false,
      );
    for (const note of plan.archived) this.storeNote(note);
    for (const note of lib.notes) {
      if (plan.trash.includes(note.id)) note.trashedAt = now;
      if (plan.untrash.includes(note.id)) note.trashedAt = null;
    }
    lib.tasks = lib.tasks.map((task) => tasks.get(task.id) ?? task);
    for (const link of plan.links) this.setManualLinks(link.taskId, link.noteIds);
    this.trashTaskRows(plan.trashTasks, now);
    for (const id of plan.deleteTags) void this.deleteTag(id);
    lib.tags = lib.tags.map((tag) => plan.tags.find((row) => row.id === tag.id) ?? tag);
    for (const id of plan.deleteSections) void this.deleteSection(id);
    for (const id of plan.deleteCourses) void this.deleteCourse(id);
    return {
      kind: 'undone',
      notes: clone([...plan.notes, ...plan.archived].filter((n) => n.id in held)),
      moved: plan.notes.map((n) => n.id),
      trashed: plan.trash,
      restored: plan.restored,
      kept: plan.kept,
    };
  }

  async saveSteps(
    change: EditorChange,
    cause: 'session' | 'auto' | null,
  ): Promise<EditorReceipt | null> {
    const current = this.library.notes.find((n) => n.id === change.noteId);
    if (!current) return null;
    const result: [EditPlan, EditorReceipt] | null = JSON.parse(
      editorStepsJson(
        this.history,
        JSON.stringify(change),
        JSON.stringify(current),
        false,
        cause,
        new Date().toISOString(),
      ),
    );
    if (!result) return null;
    this.commitEdit(current, result[0], false);
    return result[1];
  }

  async journalSteps(change: EditorChange): Promise<boolean> {
    const current = this.library.notes.find((n) => n.id === change.noteId);
    if (!current) return false;
    const entry: JournalEntry | null = JSON.parse(
      editorStepsJson(
        this.history,
        JSON.stringify(change),
        JSON.stringify(current),
        true,
        null,
        new Date().toISOString(),
      ),
    );
    if (!entry) return false;
    this.journal.set(entry.noteId, entry);
    return true;
  }

  async editNote(edit: NoteEdit): Promise<Note | null> {
    const current = this.library.notes.find((entry) => entry.id === edit.noteId);
    if (!current) return null;
    const plan: EditPlan | null = JSON.parse(
      noteEditPlanJson(
        JSON.stringify(edit),
        JSON.stringify(current),
        new Date().toISOString(),
      ),
    );
    return this.commitEdit(current, plan, true, edit.history.source === 'agent');
  }

  private commitEdit(current: Note, plan: EditPlan | null, record = true, agent = false) {
    if (!plan) return null;
    const snapshot = plan.cause && {
      id: newId(),
      noteId: current.id,
      doc: clone(current.doc),
      title: current.title,
      cause: plan.cause,
      runId: plan.runId,
      createdAt: plan.note.updatedAt,
    };
    if (record) this.recordEdit(current, plan.note, plan.runId, agent);
    this.storeNote(plan.note);
    if (snapshot) this.library.snapshots.push(snapshot);
    return plan.note;
  }

  async createNotes(inputs: NewNote[]): Promise<Note[]> {
    const notes: Note[] = JSON.parse(
      buildNotesJson(JSON.stringify(inputs), new Date().toISOString()),
    );
    const ids = new Set(this.library.notes.map((note) => note.id));
    for (const note of notes) {
      if (ids.has(note.id)) throw new Error('duplicate note id');
      ids.add(note.id);
    }
    for (const note of notes) this.storeNote(note);
    return notes;
  }

  async reviewCommand(command: ReviewCommand): Promise<ReviewOutcome> {
    const ids = new Set(
      command.kind === 'apply'
        ? [command.noteId, command.transcriptId]
        : command.notes.map((n) => n.noteId),
    );
    const notes = this.library.notes.filter((note) => ids.has(note.id));
    const taskIds = new Set(
      command.kind === 'apply'
        ? command.items.flatMap((item) => (item.kind === 'task' ? [item.taskId] : []))
        : command.tasks.map((t) => t.id),
    );
    if (command.kind === 'undo') {
      for (const task of this.library.tasks) {
        if (task.parentId && !task.trashedAt) taskIds.delete(task.parentId);
      }
    }
    const now = new Date().toISOString();
    const result: ReviewOutcome = JSON.parse(
      lectureReviewPlanJson(
        JSON.stringify(command),
        JSON.stringify(notes),
        JSON.stringify(this.library.tasks.filter((t) => taskIds.has(t.id))),
        now,
      ),
    );
    if ('Err' in result) return result;
    const plan = result.Ok;
    const created = plan.create.map((task) => TaskSchema.parse(task));
    const snapshots: Snapshot[] = plan.notes.map((note) => {
      const prior = notes.find((n) => n.id === note.id)!;
      return {
        id: newId(),
        noteId: prior.id,
        title: prior.title,
        doc: clone(prior.doc),
        cause: command.kind === 'undo' ? 'restore' : 'ai',
        runId: null,
        createdAt: note.updatedAt,
      };
    });
    // No await between validation and publishing the complete change.
    for (const note of plan.notes) {
      this.recordEdit(
        notes.find((n) => n.id === note.id)!,
        note,
      );
      this.storeNote(note);
    }
    this.library.snapshots.push(...snapshots);
    for (const task of created) {
      this.library.tasks.push(task);
      if (plan.linkTo) this.setManualLinks(task.id, [plan.linkTo]);
    }
    this.trashTaskRows(plan.trash, now);
    return result;
  }

  async applyNoteBatch(
    command: NoteBatch,
    runId: string | null,
    editorId: string | null,
  ): Promise<NoteBatchOutcome> {
    const ids =
      command.kind === 'merge' ? command.ids : command.updates.map((u) => u.noteId);
    const current = new Map(this.library.notes.map((note) => [note.id, note]));
    const result:
      | { Err: NoteBatchError }
      | {
          Ok: {
            created: Note | null;
            sources: Pick<Note, 'id' | 'archived' | 'trashedAt' | 'updatedAt'>[];
            updates: Note[];
            cause: SnapshotCause | null;
          };
        } = JSON.parse(
      noteBatchPlanJson(
        JSON.stringify(command),
        JSON.stringify(ids.map((id) => current.get(id))),
        new Date().toISOString(),
      ),
    );
    if ('Err' in result) return result;
    const { created, sources, updates, cause } = result.Ok;
    if (created && current.has(created.id)) throw new Error('duplicate note id');
    const snapshots = cause
      ? [...sources, ...updates].map(({ id, updatedAt }) => {
          const previous = current.get(id)!;
          return {
            id: newId(),
            noteId: id,
            title: previous.title,
            doc: clone(previous.doc),
            cause,
            runId,
            createdAt: updatedAt,
          };
        })
      : [];
    if (created) this.storeNote(created);
    for (const change of sources) {
      const before = current.get(change.id)!;
      this.recordEdit(
        before,
        { ...before, ...change },
        runId,
        command.kind === 'merge' && command.agent,
      );
      Object.assign(before, change);
    }
    for (const note of updates) {
      this.recordEdit(current.get(note.id)!, note, runId);
      this.storeNote(note);
    }
    this.library.snapshots.push(...snapshots);
    return { Ok: created ?? updates.find((note) => note.id === editorId) ?? null };
  }

  async applyNoteSelection(command: NoteSelection): Promise<SelectionPlan> {
    const ids = new Set(command.ids);
    const notes = new Map(
      this.library.notes
        .filter((note) => ids.has(note.id))
        .map((note) => [note.id, note]),
    );
    const rows = Array.from(notes.values(), ({ id, updatedAt, trashedAt, order }) => ({
      id,
      updatedAt,
      trashedAt,
      order,
    }));
    const plan: SelectionPlan = JSON.parse(
      noteSelectionPlanJson(
        JSON.stringify(command),
        JSON.stringify(rows),
        new Date().toISOString(),
      ),
    );
    if (plan.kind === 'apply') {
      for (const row of plan.changes) {
        const note = notes.get(row.id)!;
        note.trashedAt = row.trashedAt;
        note.order = row.order;
      }
    }
    return plan;
  }

  async purgeNote(noteId: string): Promise<void> {
    this.history.forget(noteId);
    this.journal.delete(noteId);
    this.library.notes = this.library.notes.filter((entry) => entry.id !== noteId);
    this.library.snapshots = this.library.snapshots.filter(
      (entry) => entry.noteId !== noteId,
    );
    this.attachments = this.attachments.filter((entry) => entry.noteId !== noteId);
    // `task_notes.note_id … ON DELETE CASCADE` in SQL.
    this.library.taskNoteLinks = this.library.taskNoteLinks.filter(
      (link) => link.noteId !== noteId,
    );
  }

  async listBacklinks(noteId: string): Promise<Backlink[]> {
    const target = this.library.notes.find((note) => note.id === noteId);
    if (!target) return [];
    return this.library.notes
      .filter(
        (note) =>
          !note.trashedAt &&
          wikiTargets(note).some(
            (link) =>
              link.noteId === noteId ||
              (link.noteId === null && fold(link.title) === fold(target.title)),
          ),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((note) => ({
        sourceId: note.id,
        sourceTitle: note.title,
        snippet: snippetFor(note),
        updatedAt: note.updatedAt,
      }));
  }

  /** Notes the graph and the mention scan may suggest from or to. */
  private liveNotes(): Note[] {
    return this.library.notes.filter((note) => !note.trashedAt && !note.archived);
  }

  /** Resolved links between two live notes, one per ordered pair. */
  private graphEdges(): GraphEdge[] {
    const live = new Set(this.liveNotes().map((note) => note.id));
    const byTitle = new Map<string, string>();
    for (const note of this.library.notes) {
      const key = fold(note.title);
      if (key && !byTitle.has(key)) byTitle.set(key, note.id);
    }
    const seen = new Set<string>();
    const edges: GraphEdge[] = [];
    for (const note of this.liveNotes()) {
      for (const link of wikiTargets(note)) {
        const targetId = link.noteId ?? byTitle.get(fold(link.title)) ?? null;
        if (!targetId || targetId === note.id || !live.has(targetId)) continue;
        const key = `${note.id}\u0000${targetId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ sourceId: note.id, targetId });
      }
    }
    return edges;
  }

  /**
   * Every live note scanned once for every title, through the same core rule
   * and the same Aho-Corasick automaton the SQLite adapter uses.
   */
  private graphMentions(edges: GraphEdge[]): GraphEdge[] {
    // Every title, Trash included, in library order: the first note to hold a
    // title keeps it — what a bare `[[Title]]` resolves to.
    const holders = this.library.notes;
    const scanner = mentionScanner(holders.map((note) => note.title));
    try {
      const live = this.liveNotes();
      const liveIds = new Set(live.map((note) => note.id));
      const linked = new Set(
        edges.map((edge) => `${edge.sourceId}\u0000${edge.targetId}`),
      );
      const mentions: GraphEdge[] = [];
      for (const note of live) {
        for (const position of scanner.mentionsIn(note.plainText)) {
          const targetId = holders[position]!.id;
          if (targetId === note.id || !liveIds.has(targetId)) continue;
          if (linked.has(`${note.id}\u0000${targetId}`)) continue;
          mentions.push({ sourceId: note.id, targetId });
        }
      }
      return mentions;
    } finally {
      scanner.dispose();
    }
  }

  async getGraph({ mentions }: { mentions: boolean }): Promise<LibraryGraph> {
    const edges = this.graphEdges();
    return {
      nodes: this.liveNotes().map((note) => ({
        id: note.id,
        title: note.title,
        courseId: note.courseId,
        tagIds: [...note.tagIds],
        updatedAt: note.updatedAt,
        size: note.plainText.length,
      })),
      edges,
      mentions: mentions ? this.graphMentions(edges) : [],
    };
  }

  async listUnlinkedMentions(noteId: string): Promise<UnlinkedMention[]> {
    const target = this.library.notes.find((note) => note.id === noteId);
    if (!target || target.trashedAt || target.archived) return [];
    if (!isMentionableTitle(target.title)) return [];
    // A duplicate title another note holds first is that note's to be
    // mentioned by.
    if ((await this.resolveWikiTitle(target.title)) !== noteId) return [];
    const linked = new Set(
      this.graphEdges()
        .filter((edge) => edge.targetId === noteId)
        .map((edge) => edge.sourceId),
    );
    const mentions: UnlinkedMention[] = [];
    for (const note of this.liveNotes()) {
      if (note.id === noteId || linked.has(note.id)) continue;
      const found = findMention(note.plainText, target.title);
      if (!found) continue;
      mentions.push({
        sourceId: note.id,
        sourceTitle: note.title,
        snippet: mentionSnippet(note.plainText, found),
        updatedAt: note.updatedAt,
      });
    }
    return mentions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  // -- crash recovery ------------------------------------------------------

  async writeJournal(entry: JournalEntry): Promise<void> {
    this.journal.set(entry.noteId, clone(entry));
  }

  async pendingRecoveries(): Promise<PendingRecovery[]> {
    const pending: PendingRecovery[] = [];
    for (const entry of this.journal.values()) {
      const note = this.library.notes.find((candidate) => candidate.id === entry.noteId);
      if (!note || note.trashedAt) continue;
      if (entry.writtenAt <= note.updatedAt) continue;
      pending.push({
        ...clone(entry),
        noteTitle: note.title,
        noteUpdatedAt: note.updatedAt,
      });
    }
    return pending.sort((a, b) => b.writtenAt.localeCompare(a.writtenAt));
  }

  async recoverJournal(offer: PendingRecovery): Promise<Note | null> {
    const note = this.library.notes.find((n) => n.id === offer.noteId);
    const draft = this.journal.get(offer.noteId);
    if (!note || !draft) return null;
    return this.commitEdit(
      note,
      JSON.parse(
        journalDecisionJson(
          JSON.stringify([offer, note, draft]),
          false,
          new Date().toISOString(),
        ),
      ),
    );
  }

  async discardJournal(offer: PendingRecovery): Promise<boolean> {
    const note = this.library.notes.find((n) => n.id === offer.noteId);
    const draft = this.journal.get(offer.noteId);
    if (
      !note ||
      !draft ||
      !JSON.parse(journalDecisionJson(JSON.stringify([offer, note, draft]), true, ''))
    )
      return false;
    return this.journal.delete(offer.noteId);
  }

  // -- tags ----------------------------------------------------------------

  async listTags(): Promise<Tag[]> {
    return clone(this.library.tags);
  }

  async upsertTag(tag: Tag): Promise<void> {
    const index = this.library.tags.findIndex((entry) => entry.id === tag.id);
    if (index >= 0) this.library.tags[index] = clone(tag);
    else this.library.tags.push(clone(tag));
  }

  async deleteTag(tagId: string): Promise<void> {
    this.library.tags = this.library.tags.filter((entry) => entry.id !== tagId);
    for (const note of [...this.library.notes, ...this.library.tasks]) {
      note.tagIds = note.tagIds.filter((id) => id !== tagId);
    }
  }

  async mergeTags(fromTagId: string, intoTagId: string): Promise<void> {
    for (const note of [...this.library.notes, ...this.library.tasks]) {
      if (!note.tagIds.includes(fromTagId)) continue;
      note.tagIds = [
        ...new Set(note.tagIds.map((id) => (id === fromTagId ? intoTagId : id))),
      ];
    }
    await this.deleteTag(fromTagId);
  }

  // -- snapshots -----------------------------------------------------------

  async listSnapshots(noteId: string): Promise<Omit<Snapshot, 'doc'>[]> {
    return this.library.snapshots
      .filter((entry) => entry.noteId === noteId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ doc: _doc, ...rest }) => clone(rest));
  }

  async getSnapshot(snapshotId: string): Promise<Snapshot | null> {
    const snapshot = this.library.snapshots.find((entry) => entry.id === snapshotId);
    return snapshot ? clone(snapshot) : null;
  }

  async createSnapshot(
    noteId: string,
    cause: SnapshotCause,
    runId?: string,
  ): Promise<Snapshot> {
    const note = this.library.notes.find((entry) => entry.id === noteId);
    if (!note) throw new Error(`cannot snapshot unknown note ${noteId}`);
    const snapshot: Snapshot = {
      id: newId(),
      noteId,
      doc: clone(note.doc),
      title: note.title,
      cause,
      runId: runId ?? null,
      createdAt: new Date().toISOString(),
    };
    this.library.snapshots.push(snapshot);
    return clone(snapshot);
  }

  async pruneSnapshots(noteId: string, policy: SnapshotRetentionPolicy): Promise<void> {
    const candidates = this.library.snapshots.filter((entry) => entry.noteId === noteId);
    const retained = retainedSnapshotIds(candidates, policy);
    this.library.snapshots = this.library.snapshots.filter(
      (entry) => entry.noteId !== noteId || retained.has(entry.id),
    );
  }

  async purgeTrash(trashedBefore: string): Promise<number> {
    const ids = this.library.notes
      .filter((note) => note.trashedAt && note.trashedAt <= trashedBefore)
      .map((note) => note.id);
    for (const id of ids) await this.purgeNote(id);
    return ids.length;
  }

  // -- attachments & assets ------------------------------------------------

  async listAttachments(noteId: string): Promise<Attachment[]> {
    return clone(this.attachments.filter((entry) => entry.noteId === noteId));
  }

  async saveAnnotations(expected: Attachment, updated: Attachment) {
    const current = this.attachments.find((item) => item.id === expected.id);
    if (
      !current ||
      expected.id !== updated.id ||
      expected.noteId !== updated.noteId ||
      JSON.stringify(current) !== JSON.stringify(expected)
    )
      return false;
    await this.upsertAttachment(updated);
    return true;
  }
  async editTaskLink(taskId: string, noteId: string, linked: boolean): Promise<string[]> {
    const manual = this.library.taskNoteLinks
      .filter((link) => link.taskId === taskId && link.origin === 'manual')
      .map((link) => link.noteId);
    const next: string[] = JSON.parse(
      editTaskLinksJson(JSON.stringify(manual), noteId, linked),
    );
    await this.setTaskNoteLinks(taskId, next);
    return next;
  }
  async upsertAttachment(attachment: Attachment): Promise<void> {
    const index = this.attachments.findIndex((entry) => entry.id === attachment.id);
    if (index >= 0) this.attachments[index] = clone(attachment);
    else this.attachments.push(clone(attachment));
  }

  async deleteAttachment(attachmentId: string): Promise<void> {
    this.attachments = this.attachments.filter((entry) => entry.id !== attachmentId);
  }

  async listAssets(): Promise<Asset[]> {
    return clone(this.library.assets);
  }

  // -- saved searches & templates ------------------------------------------

  async listSavedSearches(): Promise<SavedSearch[]> {
    return clone(this.library.savedSearches);
  }

  async upsertSavedSearch(search: SavedSearch): Promise<void> {
    const index = this.library.savedSearches.findIndex((entry) => entry.id === search.id);
    if (index >= 0) this.library.savedSearches[index] = clone(search);
    else this.library.savedSearches.push(clone(search));
  }

  async deleteSavedSearch(searchId: string): Promise<void> {
    this.library.savedSearches = this.library.savedSearches.filter(
      (entry) => entry.id !== searchId,
    );
  }

  // -- tasks ---------------------------------------------------------------

  async listTasks(query: TaskQuery): Promise<Task[]> {
    const expression = noteTextExpression({ text: query.text });
    const matchText = expression && compileNoteText(expression);
    const matches = this.library.tasks.filter((task) => {
      const scope = query.scope ?? 'live';
      if (scope === 'live' && task.trashedAt) return false;
      if (scope === 'trashed' && !task.trashedAt) return false;
      if (query.status && !query.status.includes(task.status)) return false;
      if (query.courseId !== undefined && task.courseId !== query.courseId) return false;
      if (query.parentId !== undefined && task.parentId !== query.parentId) return false;
      if (query.noteId !== undefined) {
        const linked = this.library.taskNoteLinks.some(
          (link) => link.taskId === task.id && link.noteId === query.noteId,
        );
        if (!linked) return false;
      }
      if (query.dueBefore !== undefined) {
        if (!task.dueAt || task.dueAt > query.dueBefore) return false;
      }
      if (matchText && !matchText(this.taskFields(task))) return false;
      return true;
    });

    const sorted = [...matches];
    switch (query.sort) {
      case 'created':
        sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        break;
      case 'updated':
        sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        break;
      case 'priority':
        sorted.sort(
          (a, b) =>
            PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || byDueDate(a, b),
        );
        break;
      case 'manual':
        sorted.sort((a, b) => a.order - b.order || byDueDate(a, b));
        break;
      default:
        sorted.sort(
          (a, b) =>
            byDueDate(a, b) ||
            a.order - b.order ||
            a.createdAt.localeCompare(b.createdAt),
        );
    }

    const offset = query.offset ?? 0;
    const limit = query.limit ?? sorted.length;
    return clone(sorted.slice(offset, offset + limit));
  }

  async getTask(taskId: string): Promise<Task | null> {
    const task = this.library.tasks.find((entry) => entry.id === taskId);
    return task ? clone(task) : null;
  }

  async searchTasks(text: string, limit: number): Promise<Task[]> {
    if (!text.trim()) return [];
    const live = this.library.tasks.filter((task) => !task.trashedAt);
    const scores = bm25Rank(
      live.map((task) => ({ id: task.id, fields: this.taskFields(task) })),
      text.trim().split(/\s+/).filter(Boolean),
      TASK_BM25_WEIGHTS,
    );
    return clone(
      live
        .filter((task) => (scores.get(task.id) ?? 0) > 0)
        .sort((a, b) => (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0))
        .slice(0, limit),
    );
  }

  async recordCommand(command: RecordCommand): Promise<RecordResult> {
    const terms =
      command.kind === 'setTerm'
        ? this.library.courseTerms.filter((row) => row.courseId === command.courseId)
        : [];
    const current =
      command.kind === 'refreshLink'
        ? this.attachments.find((file) => file.id === command.id)
        : null;
    const result: RecordResult = JSON.parse(
      recordPlanJson(JSON.stringify([command, terms, current]), new Date().toISOString()),
    );
    switch (result.kind) {
      case 'search':
        await this.upsertSavedSearch(result.value);
        break;
      case 'template':
        await this.upsertTemplate(NoteTemplateSchema.parse(result.value));
        break;
      case 'attachment':
        await this.upsertAttachment(AttachmentSchema.parse(result.value));
        break;
      case 'term':
        await this.upsertCourseTerm(CourseTermSchema.parse(result.value));
        break;
      case 'unchanged':
        break;
    }
    return result;
  }

  async taskBatch(command: TaskBatch) {
    const now = new Date().toISOString();
    const plan: TaskBatchPlan = JSON.parse(
      taskBatchPlanJson(JSON.stringify(command), JSON.stringify(this.library.tasks), now),
    );
    const tasks = plan.tasks.map((row) => TaskSchema.parse(row));
    // Validate before applying any rows, then publish without an await.
    const changed = new Map(tasks.map((t) => [t.id, t]));
    this.library.tasks = this.library.tasks.map((task) => {
      const row = changed.get(task.id);
      changed.delete(task.id);
      return row ?? task;
    });
    this.library.tasks.push(...changed.values());
    return plan.summary;
  }

  async taskCommand(command: TaskCommand): Promise<TaskOutcome> {
    const result: TaskOutcome = JSON.parse(
      taskPlanJson(
        JSON.stringify(command),
        JSON.stringify(this.library.tasks),
        new Date().toISOString(),
      ),
    );
    if ('Err' in result) return result;
    if (
      command.kind === 'create' &&
      command.noteIds.some((id) => !this.library.notes.some((note) => note.id === id))
    )
      throw new Error('unknown note');
    const changed = [result.Ok.task, ...result.Ok.children].map((task) =>
      TaskSchema.parse(task),
    );
    for (const task of changed) await this.upsertTask(task);
    if (command.kind === 'create' && command.noteIds.length)
      await this.setTaskNoteLinks(command.task.id, [...new Set(command.noteIds)]);
    return result;
  }

  async claimReminders(): Promise<Task[]> {
    const due = this.dueReminders(true);
    if (due.length) {
      const byId = new Map(due.map((task) => [task.id, task]));
      this.library.tasks = this.library.tasks.map((task) => byId.get(task.id) ?? task);
    }
    return clone(due);
  }

  async upsertTask(task: Task): Promise<void> {
    const index = this.library.tasks.findIndex((entry) => entry.id === task.id);
    if (index >= 0) this.library.tasks[index] = clone(task);
    else this.library.tasks.push(clone(task));
  }

  async upsertTaskIfUnchanged(task: Task, baseUpdatedAt: string): Promise<boolean> {
    const existing = this.library.tasks.find((entry) => entry.id === task.id);
    if (!existing || existing.updatedAt !== baseUpdatedAt) return false;
    await this.upsertTask(task);
    return true;
  }

  async trashTasks(taskIds: string[]): Promise<void> {
    this.trashTaskRows(taskIds, new Date().toISOString());
  }

  private trashTaskRows(taskIds: string[], stamp: string): void {
    if (!taskIds.length) return;
    for (const task of this.library.tasks) {
      const targeted =
        taskIds.includes(task.id) || (task.parentId && taskIds.includes(task.parentId));
      if (targeted && !task.trashedAt) {
        task.trashedAt = stamp;
        task.updatedAt = stamp;
      }
    }
  }

  async restoreTasks(taskIds: string[]): Promise<void> {
    const stamp = new Date().toISOString();
    // A restored subtask whose parent is still in Trash would be invisible in
    // every view, so lift the parent with it.
    const parentIds = this.library.tasks
      .filter((task) => taskIds.includes(task.id) && task.parentId)
      .map((task) => task.parentId as string);
    const lifted = new Set([...taskIds, ...parentIds]);
    for (const task of this.library.tasks) {
      if (lifted.has(task.id) || (task.parentId && lifted.has(task.parentId))) {
        task.trashedAt = null;
        task.updatedAt = stamp;
      }
    }
  }

  async purgeTrashedTasks(trashedBefore: string): Promise<number> {
    const doomed = this.library.tasks
      .filter((task) => task.trashedAt && task.trashedAt <= trashedBefore)
      .map((task) => task.id);
    if (!doomed.length) return 0;
    // `parent_id … ON DELETE CASCADE` in SQL; explicit here.
    const withChildren = new Set(doomed);
    for (const task of this.library.tasks) {
      if (task.parentId && withChildren.has(task.parentId)) withChildren.add(task.id);
    }
    this.library.tasks = this.library.tasks.filter((task) => !withChildren.has(task.id));
    this.library.taskNoteLinks = this.library.taskNoteLinks.filter(
      (link) => !withChildren.has(link.taskId),
    );
    return doomed.length;
  }

  async listDueReminders(): Promise<Task[]> {
    return this.dueReminders(false);
  }

  private dueReminders(claim: boolean): Task[] {
    return JSON.parse(
      taskRemindersJson(
        JSON.stringify(this.library.tasks),
        new Date().toISOString(),
        claim,
      ),
    );
  }

  async listTaskNoteLinks(): Promise<TaskNoteLink[]> {
    return clone(this.library.taskNoteLinks);
  }

  async setTaskNoteLinks(taskId: string, noteIds: string[]): Promise<void> {
    this.setManualLinks(taskId, noteIds);
  }

  private setManualLinks(taskId: string, noteIds: string[]): void {
    this.library.taskNoteLinks = this.library.taskNoteLinks.filter(
      (link) => !(link.taskId === taskId && link.origin === 'manual'),
    );
    for (const noteId of noteIds) {
      const existing = this.library.taskNoteLinks.find(
        (link) => link.taskId === taskId && link.noteId === noteId,
      );
      // An explicit link outranks an inline mention and must survive the chip
      // being deleted from the prose.
      if (existing) existing.origin = 'manual';
      else this.library.taskNoteLinks.push({ taskId, noteId, origin: 'manual' });
    }
  }

  /** Fields tasks are ranked over, padded to the shared five-column shape. */
  private taskFields(task: Task): RankedFields {
    const course = this.library.courses.find((entry) => entry.id === task.courseId);
    return [task.title, task.details, course?.name ?? '', '', ''];
  }

  /** Rebuild the `mention` links one note's document implies. */
  private rebuildTaskMentions(note: Note): void {
    this.library.taskNoteLinks = this.library.taskNoteLinks.filter(
      (link) => !(link.noteId === note.id && link.origin === 'mention'),
    );
    for (const taskId of taskRefIds(note)) {
      const known = this.library.tasks.some((task) => task.id === taskId);
      const already = this.library.taskNoteLinks.some(
        (link) => link.taskId === taskId && link.noteId === note.id,
      );
      if (known && !already) {
        this.library.taskNoteLinks.push({ taskId, noteId: note.id, origin: 'mention' });
      }
    }
  }

  // -- course vocabulary ---------------------------------------------------

  async listNoteTexts(courseId: string | null): Promise<NoteText[]> {
    return this.library.notes
      .filter(
        (note) => !note.trashedAt && (courseId === null || note.courseId === courseId),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 5_000)
      .map((note) => ({ id: note.id, title: note.title, plainText: note.plainText }));
  }

  async listCourseTerms(courseId: string | null): Promise<CourseTerm[]> {
    return clone(
      this.library.courseTerms
        .filter((entry) => courseId === null || entry.courseId === courseId)
        .sort((a, b) => a.term.localeCompare(b.term)),
    );
  }

  async upsertCourseTerm(term: CourseTerm): Promise<void> {
    // `INSERT OR REPLACE` against both the id and `UNIQUE (course_id, term)`.
    this.library.courseTerms = this.library.courseTerms.filter(
      (entry) =>
        entry.id !== term.id &&
        !(entry.courseId === term.courseId && entry.term === term.term),
    );
    this.library.courseTerms.push(clone(term));
  }

  async deleteCourseTerm(termId: string): Promise<void> {
    this.library.courseTerms = this.library.courseTerms.filter(
      (entry) => entry.id !== termId,
    );
  }

  async listTemplates(): Promise<NoteTemplate[]> {
    return clone(this.library.templates);
  }

  async upsertTemplate(template: NoteTemplate): Promise<void> {
    const index = this.library.templates.findIndex((entry) => entry.id === template.id);
    if (index >= 0) this.library.templates[index] = clone(template);
    else this.library.templates.push(clone(template));
  }

  async deleteTemplate(templateId: string): Promise<void> {
    this.library.templates = this.library.templates.filter(
      (entry) => entry.id !== templateId,
    );
  }

  // -- whole-library -------------------------------------------------------

  async exportLibrary(): Promise<Library> {
    return clone({
      ...this.library,
      attachments: this.attachments,
      exportedAt: new Date().toISOString(),
    });
  }

  async importLibrary(library: Library, mode: 'replace' | 'merge'): Promise<void> {
    this.history.clear();
    if (mode === 'replace') {
      this.library = clone(library);
      this.journal.clear();
      this.attachments = clone(library.attachments);
      return;
    }
    for (const course of library.courses) await this.upsertCourse(course);
    for (const section of library.sections) await this.upsertSection(section);
    for (const tag of library.tags) await this.upsertTag(tag);
    for (const note of library.notes) await this.upsertNote(note);
    for (const attachment of library.attachments) await this.upsertAttachment(attachment);
    for (const asset of library.assets) {
      const index = this.library.assets.findIndex((entry) => entry.id === asset.id);
      if (index >= 0) this.library.assets[index] = clone(asset);
      else this.library.assets.push(clone(asset));
    }
    for (const snapshot of library.snapshots) {
      const index = this.library.snapshots.findIndex((entry) => entry.id === snapshot.id);
      if (index >= 0) this.library.snapshots[index] = clone(snapshot);
      else this.library.snapshots.push(clone(snapshot));
    }
    for (const search of library.savedSearches) await this.upsertSavedSearch(search);
    for (const template of library.templates) await this.upsertTemplate(template);
    for (const task of library.tasks) await this.upsertTask(task);
    for (const link of library.taskNoteLinks) {
      const existing = this.library.taskNoteLinks.find(
        (entry) => entry.taskId === link.taskId && entry.noteId === link.noteId,
      );
      if (existing) existing.origin = link.origin;
      else this.library.taskNoteLinks.push(clone(link));
    }
    for (const term of library.courseTerms) await this.upsertCourseTerm(term);
  }

  /** Test seam: wipe everything between test cases. */
  reset(): void {
    this.history.clear();
    this.library = emptyLibrary();
    this.attachments = [];
    this.journal.clear();
  }

  /** Test seam: quickly stock the store without going through commands. */
  seedNote(partial: Parameters<typeof createNote>[0]): Note {
    const note = createNote(partial);
    note.plainText = flattenDoc(note.doc);
    this.library.notes.push(note);
    return clone(note);
  }
}

export const memoryLibraryAdapter = new MemoryLibraryAdapter();
export { MemoryLibraryAdapter };
