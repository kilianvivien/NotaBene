/**
 * The NotaBene contract.
 *
 * Everything that crosses a trust boundary — a backup being restored, a note
 * arriving from the MCP server, a structured payload an LLM produced — is
 * parsed through these schemas before it can touch the library. Nothing else in
 * the app defines the shape of a note; when the model changes, it changes here
 * first and TypeScript points at every caller that has to follow.
 */
import { z } from 'zod';

/** Bumped whenever a persisted shape changes. See `migrations.ts`. */
export const SCHEMA_VERSION = 13;

const id = z.string().min(1);
const isoDate = z.string().datetime({ offset: true });
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected #rrggbb');

// ---------------------------------------------------------------------------
// Document model
// ---------------------------------------------------------------------------

/**
 * ProseMirror/TipTap document JSON. Deliberately structural rather than
 * exhaustive: the node vocabulary belongs to the editor extensions, and pinning
 * every node type here would mean touching the contract for every new block.
 * What we do guarantee is that the tree is well-formed, so the flattener, the
 * export pipeline, and the search indexer can walk it without defensive checks.
 */
export type DocNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
};

export const DocNodeSchema: z.ZodType<DocNode> = z.lazy(() =>
  z.object({
    type: z.string().min(1),
    attrs: z.record(z.string(), z.unknown()).optional(),
    content: z.array(DocNodeSchema).optional(),
    marks: z
      .array(
        z.object({
          type: z.string().min(1),
          attrs: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .optional(),
    text: z.string().optional(),
  }),
);

export const NoteDocSchema = z.object({
  type: z.literal('doc'),
  /** Document-level authoring metadata such as a long-form word target. */
  attrs: z.record(z.string(), z.unknown()).optional(),
  content: z.array(DocNodeSchema).default([]),
});
export type NoteDoc = z.infer<typeof NoteDocSchema>;

// ---------------------------------------------------------------------------
// Library entities
// ---------------------------------------------------------------------------

/** A floating calendar date, `YYYY-MM-DD` — a day, not an instant. */
const localDate = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const MINUTES_PER_DAY = 24 * 60;
/** A year of dated sessions — five a week for forty weeks — with room. */
export const MAX_COURSE_MEETINGS = 400;

/**
 * One class meeting (schema v10, plan §4 item 1): by default a single dated
 * session (`from === until`), which is what a school's weekly export holds;
 * a weekly series when `until` is later. Times are
 * **floating local minutes** from midnight and dates are floating days, for
 * the reason `recurrence.ts` computes in local time: a 10:00 lecture is at
 * 10:00 on both sides of a clock change, and a timetable is never "in" a
 * zone. `skip` holds the days it does not meet (a holiday, an `EXDATE`).
 */
export const CourseMeetingSchema = z
  .object({
    id,
    /** The session's own name — "Conférence sur la corruption" — when it is
     * more than the course's; the lecture note is titled from it. */
    title: z.string().trim().max(300).nullable().default(null),
    /** 0 = Sunday … 6 = Saturday, as `Recurrence.weekdays`. */
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    start: z
      .number()
      .int()
      .min(0)
      .max(MINUTES_PER_DAY - 1),
    // 23:59 at the latest: midnight is the next day's 00:00, which neither a
    // time field nor an iCalendar time can say as "24:00".
    end: z
      .number()
      .int()
      .min(1)
      .max(MINUTES_PER_DAY - 1),
    location: z.string().trim().max(200).nullable().default(null),
    from: localDate,
    until: localDate,
    skip: z.array(localDate).max(366).default([]),
    /** The template a lecture note for this meeting starts from; the
     * course's own otherwise. */
    templateId: id.nullable().default(null),
    /** `ics:{UID}` for a meeting a calendar import wrote, so next term's
     * re-import updates rather than duplicates. */
    importKey: z.string().min(1).max(2_000).nullable().default(null),
  })
  .refine((meeting) => meeting.end > meeting.start, {
    message: 'a meeting ends after it starts',
    path: ['end'],
  })
  .refine((meeting) => meeting.until >= meeting.from, {
    message: 'a meeting’s last day is on or after its first',
    path: ['until'],
  });
export type CourseMeeting = z.infer<typeof CourseMeetingSchema>;

export const CourseSchema = z.object({
  id,
  name: z.string().min(1),
  color: hexColor,
  /** Emoji or lucide icon name; emoji reads better in a dense sidebar. */
  icon: z.string().default('📘'),
  professor: z.string().optional(),
  semester: z.string().optional(),
  credits: z.number().int().nonnegative().optional(),
  /** Free-form timetable slot, e.g. "Mon 10:00–12:00". Display only, and
   * never parsed: the timetable proper is `meetings`. */
  schedule: z.string().optional(),
  /** The course's timetable (schema v10). Stored as JSON on the course, not a
   * table: a handful of rows that travel with it and are never queried
   * across courses. */
  meetings: z.array(CourseMeetingSchema).max(MAX_COURSE_MEETINGS).default([]),
  /** Whether *Start lecture* records: ready but not pressed (`ask`), at once
   * (`always`), or not at all (`never`). */
  lectureRecording: z.enum(['ask', 'always', 'never']).default('ask'),
  /** A notification when a meeting starts. Off: in a lecture hall a
   * notification is noise unless the student asked for it. */
  lectureNotify: z.boolean().default(false),
  order: z.number().int().nonnegative().default(0),
  archived: z.boolean().default(false),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Course = z.infer<typeof CourseSchema>;

export const SectionSchema = z.object({
  id,
  courseId: id,
  name: z.string().min(1),
  order: z.number().int().nonnegative().default(0),
});
export type Section = z.infer<typeof SectionSchema>;

/**
 * `author` and `source` arrived with the importers (schema v9): Obsidian and
 * Notion frontmatter carries both routinely, and folding them into `topic`
 * would lose the one thing that makes a researcher's library facetable.
 */
export const TAG_NAMESPACES = [
  'topic',
  'prof',
  'semester',
  'exam',
  'type',
  'author',
  'source',
] as const;
export const TagNamespaceSchema = z.enum(TAG_NAMESPACES);
export type TagNamespace = z.infer<typeof TagNamespaceSchema>;
export const DEFAULT_TAG_COLOR = '#9b5c2f';
export const TAG_COLORS = [
  '#9b5c2f',
  '#3478c7',
  '#7d5aa8',
  '#aa4e6e',
  '#4b7c58',
  '#b56b22',
  '#4d7f8d',
  '#6f6b64',
] as const;

export const TagSchema = z.object({
  id,
  /** `null` for a plain free tag; a namespace makes it facetable in search. */
  namespace: TagNamespaceSchema.nullable().default(null),
  name: z.string().min(1),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .default(DEFAULT_TAG_COLOR),
});
export type Tag = z.infer<typeof TagSchema>;

export const NoteSchema = z.object({
  id,
  courseId: id.nullable().default(null),
  sectionId: id.nullable().default(null),
  title: z.string().default(''),
  doc: NoteDocSchema,
  /**
   * Flattened text, derived from `doc` on every write. Persisted (rather than
   * recomputed) because it is what FTS5 indexes and what list snippets render.
   */
  plainText: z.string().default(''),
  tagIds: z.array(id).default([]),
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  /** Set when the note is in Trash; `null` for live notes. */
  trashedAt: isoDate.nullable().default(null),
  createdAt: isoDate,
  updatedAt: isoDate,
  /** Manual ordering within a section; ties break on `updatedAt`. */
  order: z.number().int().nonnegative().default(0),
  /**
   * `"{source}:{path}"` for a note an importer wrote — `obsidian:Physics/Week
   * 4.md`, `document:Lecture 3.pdf`. A path rather than a content hash, so a
   * second import of the same vault is a choice the preview offers (skip,
   * update, duplicate) rather than a silent copy. `null` for a typed note.
   */
  importKey: z.string().min(1).max(2_000).nullable().default(null),
  /** When the importer last wrote this note. Separate from `createdAt`, which
   * keeps the source file's own date so a migrated library keeps its order. */
  importedAt: isoDate.nullable().default(null),
  /**
   * `{meetingId}:{YYYY-MM-DD}` for the note `lecture.start` opened for one
   * meeting on one day (schema v10). A key rather than a title match, so a
   * renamed note is still today's lecture. `null` for every other note.
   */
  lectureKey: z.string().min(1).max(200).nullable().default(null),
});
export type Note = z.infer<typeof NoteSchema>;

/** What the note list and search results render — never the full document,
 * and not provenance, which only the inspector reads. */
export const NoteSummarySchema = NoteSchema.omit({
  doc: true,
  plainText: true,
  importKey: true,
  importedAt: true,
  lectureKey: true,
}).extend({
  snippet: z.string().default(''),
  semanticBlock: z.number().int().nonnegative().optional(),
  mostWords: z.boolean().optional(),
  pdfHit: z
    .object({ attachmentId: z.string(), page: z.number().int().positive() })
    .optional(),
});
export type NoteSummary = z.infer<typeof NoteSummarySchema>;

/**
 * A summary with the relevance score that put it there.
 *
 * Nested rather than merged into `NoteSummary`: a score describes a query
 * result, not a note, and every existing consumer of a summary — the note list,
 * the palette, the MCP payload — would otherwise gain a field that means
 * nothing to it.
 */
export const NoteMatchSchema = z.object({
  note: NoteSummarySchema,
  /** Larger is closer. Comparable within one result set, not across queries. */
  score: z.number(),
});
export type NoteMatch = z.infer<typeof NoteMatchSchema>;

/** Content-addressed blob: images, drawing renders, attachment payloads, audio. */
export const AssetSchema = z.object({
  /** SHA-256 of the bytes — identity and deduplication in one. */
  id,
  mime: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  createdAt: isoDate,
});
export type Asset = z.infer<typeof AssetSchema>;

export const PdfAnnotationRectSchema = z.object({
  /** PDF user-space coordinates, independent of the reader's current zoom. */
  x1: z.number(),
  y1: z.number(),
  x2: z.number(),
  y2: z.number(),
});
export type PdfAnnotationRect = z.infer<typeof PdfAnnotationRectSchema>;

export const PdfAnnotationColorSchema = z.enum(['yellow', 'green', 'blue', 'pink']);
export type PdfAnnotationColor = z.infer<typeof PdfAnnotationColorSchema>;

export const PdfAnnotationSchema = z.object({
  id,
  page: z.number().int().positive(),
  rects: z.array(PdfAnnotationRectSchema).min(1),
  text: z.string().min(1),
  comment: z.string().default(''),
  color: PdfAnnotationColorSchema.default('yellow'),
  createdAt: isoDate,
  updatedAt: isoDate,
  /**
   * Where the highlight was made (schema v11). `pdf` is one read from the
   * file's own annotation dictionary — Preview, an iPad — and editable here
   * like any other once imported.
   */
  origin: z.enum(['notabene', 'pdf']).default('notabene'),
  /** What finds a `pdf` highlight again on a re-import: subtype, page and
   * geometry (`lib/pdf/foreignAnnotations.ts`). `null` for NotaBene's own. */
  externalKey: z.string().min(1).max(300).nullable().default(null),
  /** When the file last wrote it. `updatedAt` later than this means the
   * student edited it here, and a re-import leaves it alone. */
  importedAt: isoDate.nullable().default(null),
});
export type PdfAnnotation = z.infer<typeof PdfAnnotationSchema>;

export const AttachmentSchema = z.object({
  id,
  noteId: id,
  assetId: id,
  name: z.string().min(1),
  createdAt: isoDate,
  annotations: z.array(PdfAnnotationSchema).default([]),
  /**
   * The page this attachment was saved from, for a web link; `null` for a file.
   *
   * A link attachment is not a different kind of row — it is an ordinary
   * attachment whose asset happens to be a Markdown snapshot of a page. That is
   * what lets it preview, export and import through the paths files already
   * use; this field and `fetchedAt` are the only things that make it a link.
   */
  url: z.string().url().nullable().default(null),
  /** When the snapshot was taken. `null` for a file. */
  fetchedAt: isoDate.nullable().default(null),
  /**
   * Every `externalKey` ever imported from this file (schema v11). A key here
   * with no highlight carrying it is one the student deleted, and a re-import
   * does not bring it back.
   */
  importedAnnotationKeys: z.array(z.string().min(1).max(300)).max(20_000).default([]),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

/** `import` is the version a re-import replaced (schema v9). */
export const SNAPSHOT_CAUSES = [
  'auto',
  'session',
  'restore',
  'ai',
  'agent',
  'import',
] as const;
export const SnapshotCauseSchema = z.enum(SNAPSHOT_CAUSES);
export type SnapshotCause = z.infer<typeof SnapshotCauseSchema>;

export const SnapshotSchema = z.object({
  id,
  noteId: id,
  doc: NoteDocSchema,
  title: z.string().default(''),
  cause: SnapshotCauseSchema,
  /** Groups every pre-edit version written by one in-app agent run. */
  runId: id.nullable().default(null),
  createdAt: isoDate,
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

/**
 * In-flight editor state, written ahead of the debounced autosave.
 *
 * Not part of `LibrarySchema`, and deliberately so: a journal row is a few
 * seconds of unsaved typing, not library content. It has nothing to say in a
 * backup, and it disappears the moment its note reaches disk. It lives in the
 * contract because it crosses IPC, not because it is persisted for keeps —
 * which is why adding it needed no `SCHEMA_VERSION` bump: `editor_journal` has
 * been part of schema v1 since the first migration.
 */
export const JournalEntrySchema = z.object({
  noteId: id,
  doc: NoteDocSchema,
  title: z.string().default(''),
  writtenAt: isoDate,
});
export type JournalEntry = z.infer<typeof JournalEntrySchema>;

/** A journal entry that outlived its note's last save, with enough of the note
 * to describe the choice the recovery prompt is asking the user to make. */
export const PendingRecoverySchema = JournalEntrySchema.extend({
  noteTitle: z.string().default(''),
  noteUpdatedAt: isoDate,
});
export type PendingRecovery = z.infer<typeof PendingRecoverySchema>;

export const SavedSearchSchema = z.object({
  id,
  name: z.string().min(1),
  /** Raw query string in the app's search syntax; parsed at run time. */
  query: z.string(),
  createdAt: isoDate,
});
export type SavedSearch = z.infer<typeof SavedSearchSchema>;

export const NoteTemplateSchema = z.object({
  id,
  name: z.string().min(1),
  /** `null` = global template, otherwise scoped to one course. */
  courseId: id.nullable().default(null),
  titlePattern: z.string().default(''),
  doc: NoteDocSchema,
  tagIds: z.array(id).default([]),
});
export type NoteTemplate = z.infer<typeof NoteTemplateSchema>;

/** A note that contains a wiki link to another note. */
export const BacklinkSchema = z.object({
  sourceId: id,
  sourceTitle: z.string(),
  snippet: z.string().default(''),
  updatedAt: isoDate,
});
export type Backlink = z.infer<typeof BacklinkSchema>;

/**
 * The library as the graph view draws it.
 *
 * Not part of `LibrarySchema`, and it must not become part of it: every field
 * is derived from notes and their wiki links on each read, so a backup has
 * nothing to carry and there was no `SCHEMA_VERSION` to bump.
 */
export const GraphNodeSchema = z.object({
  id,
  title: z.string().default(''),
  courseId: id.nullable().default(null),
  tagIds: z.array(id).default([]),
  updatedAt: isoDate,
  /** Characters of text in the note — what a dot's size is drawn from. */
  size: z.number().int().nonnegative().default(0),
});
export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z.object({ sourceId: id, targetId: id });
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const LibraryGraphSchema = z.object({
  nodes: z.array(GraphNodeSchema),
  /** Resolved wiki links between two live notes, one per ordered pair. */
  edges: z.array(GraphEdgeSchema),
  /** Unlinked mentions as edges; empty unless they were asked for. */
  mentions: z.array(GraphEdgeSchema).default([]),
});
export type LibraryGraph = z.infer<typeof LibraryGraphSchema>;

/**
 * Notes an on-device sentence model finds close in meaning, for the graph.
 * Derived like `LibraryGraphSchema`, and like it never part of a backup.
 */
export const MeaningPairSchema = z.object({
  sourceId: id,
  targetId: id,
  /** Cosine similarity, comparable only within one read. */
  score: z.number().min(-1.001).max(1.001),
});
export type MeaningPair = z.infer<typeof MeaningPairSchema>;

export const MeaningGraphSchema = z.object({
  pairs: z.array(MeaningPairSchema).max(20_000),
  /** Live notes the model has read so far, out of `total`. */
  indexed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type MeaningGraph = z.infer<typeof MeaningGraphSchema>;

/**
 * An audio attachment and its size on disk (plan §6 item 7), for Settings →
 * Recording's storage list. A read across IPC, never library data: no
 * `SCHEMA_VERSION`, and it stays out of `LibrarySchema`.
 */
export const RecordingUsageSchema = z.object({
  attachmentId: id,
  noteId: id,
  courseId: id.nullable(),
  assetId: id,
  mime: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type RecordingUsage = z.infer<typeof RecordingUsageSchema>;

/** What compacting one recording's asset did. */
export const CompactOutcomeSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('compacted'),
    asset: AssetSchema,
    beforeBytes: z.number().int().nonnegative(),
  }),
  z.object({ outcome: z.literal('alreadyCompact') }),
]);
export type CompactOutcome = z.infer<typeof CompactOutcomeSchema>;

/** A note that names another by title without linking to it. */
export const UnlinkedMentionSchema = z.object({
  sourceId: id,
  sourceTitle: z.string(),
  snippet: z.string().default(''),
  updatedAt: isoDate,
});
export type UnlinkedMention = z.infer<typeof UnlinkedMentionSchema>;

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export const TASK_STATUSES = ['todo', 'inProgress', 'done'] as const;
export const TaskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high'] as const;
export const TaskPrioritySchema = z.enum(TASK_PRIORITIES);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const RECURRENCE_FREQS = ['daily', 'weekly', 'monthly'] as const;
export const RecurrenceFreqSchema = z.enum(RECURRENCE_FREQS);
export type RecurrenceFreq = z.infer<typeof RecurrenceFreqSchema>;

/**
 * Deliberately three presets rather than an iCalendar rule. A weekly problem set
 * and a monthly report are what a semester actually contains; RRULE would be a
 * large surface to validate through Zod and MCP in exchange for cases nobody has
 * asked for.
 */
export const RecurrenceSchema = z.object({
  freq: RecurrenceFreqSchema,
  interval: z.number().int().min(1).max(52).default(1),
  /** 0 = Sunday … 6 = Saturday. Only read when `freq` is `weekly`. */
  weekdays: z.array(z.number().int().min(0).max(6)).default([]),
  /**
   * The day of the month a monthly task belongs to, 1–31 (schema v9). Only
   * read when `freq` is `monthly`. Without it the next date was computed from
   * the current one, so a task due on the 31st clamped to 28 February and then
   * stayed on the 28th for good; with it, March is the 31st again. Set by the
   * command layer from the due date — callers never need to supply it.
   */
  monthDay: z.number().int().min(1).max(31).nullable().default(null),
});
export type Recurrence = z.infer<typeof RecurrenceSchema>;

export const TaskSchema = z.object({
  id,
  title: z.string().min(1).max(500),
  /**
   * Plain text, deliberately not a note document: a task is a line item, and a
   * task that wants a document should link to one.
   */
  details: z.string().max(10_000).default(''),
  status: TaskStatusSchema.default('todo'),
  priority: TaskPrioritySchema.default('none'),
  /** A task outlives its course, exactly as a note does. */
  courseId: id.nullable().default(null),
  /** One level only — a subtask never has subtasks of its own. */
  parentId: id.nullable().default(null),
  tagIds: z.array(id).default([]),
  dueAt: isoDate.nullable().default(null),
  /** Separate from `dueAt` so "the evening before" is expressible. */
  remindAt: isoDate.nullable().default(null),
  /** Stamped when the notification is delivered, so it fires exactly once. */
  remindedAt: isoDate.nullable().default(null),
  /** Top-level tasks only; a subtask that recurred would outlive its parent. */
  recurrence: RecurrenceSchema.nullable().default(null),
  completedAt: isoDate.nullable().default(null),
  /** Survives a recurrence rollover, which clears `completedAt`. */
  lastCompletedAt: isoDate.nullable().default(null),
  /** Set when the task is in Trash; `null` for live tasks. */
  trashedAt: isoDate.nullable().default(null),
  createdAt: isoDate,
  updatedAt: isoDate,
  /** Manual ordering within a status group; ties break on `dueAt`. */
  order: z.number().int().nonnegative().default(0),
  /** `ics:{UID}` for a task a calendar import wrote; `null` otherwise. Added
   * with `Note.importKey` in schema v9 so both share one migration. */
  importKey: z.string().min(1).max(2_000).nullable().default(null),
});
export type Task = z.infer<typeof TaskSchema>;

export const TaskNoteLinkSchema = z.object({
  taskId: id,
  noteId: id,
  /**
   * `mention` rows are derived from the note's document and rebuilt on every
   * save, the way `note_links` are. `manual` rows are the student's and are
   * never rebuilt away — deleting the chip from a paragraph must not silently
   * detach a link they made from the inspector.
   */
  origin: z.enum(['manual', 'mention']).default('manual'),
});
export type TaskNoteLink = z.infer<typeof TaskNoteLinkSchema>;

// ---------------------------------------------------------------------------
// Course vocabulary
// ---------------------------------------------------------------------------

export const COURSE_TERM_STATUSES = ['accepted', 'rejected'] as const;
export const CourseTermStatusSchema = z.enum(COURSE_TERM_STATUSES);
export type CourseTermStatus = z.infer<typeof CourseTermStatusSchema>;

/** Longest term the vocabulary keeps. Long enough for "cycle de Krebs" and
 * "ultra vires", short enough that a pasted sentence is refused. */
export const MAX_COURSE_TERM_LENGTH = 60;

/**
 * A word the student told NotaBene about, for one course.
 *
 * Only this curated half of a course's vocabulary is library data. The words
 * the completer finds in the notes themselves are derived on demand and never
 * stored, the way the search index is — so a backup carries what the student
 * decided, and nothing that the notes could not regenerate.
 *
 * `rejected` is the half that matters most: a typo repeated in three lectures
 * would otherwise be harvested and offered back forever.
 */
export const CourseTermSchema = z.object({
  id,
  courseId: id,
  term: z.string().trim().min(1).max(MAX_COURSE_TERM_LENGTH),
  status: CourseTermStatusSchema.default('accepted'),
  /** Who put it on the list — `ai` when the student accepted a model's
   * proposal, which is still their decision but worth being able to tell. */
  source: z.enum(['user', 'ai']).default('user'),
  createdAt: isoDate,
});
export type CourseTerm = z.infer<typeof CourseTermSchema>;

// ---------------------------------------------------------------------------
// Library envelope — what backups and full exports carry
// ---------------------------------------------------------------------------

/**
 * The whole library in one validated envelope. Note what is absent: settings
 * and API keys. Backups must never be able to leak a key, so secrets simply
 * have no representation in this shape (PRD §5.4).
 */
export const LibrarySchema = z.object({
  schemaVersion: z.number().int().positive(),
  exportedAt: isoDate,
  appVersion: z.string().default('0.0.0'),
  courses: z.array(CourseSchema).default([]),
  sections: z.array(SectionSchema).default([]),
  notes: z.array(NoteSchema).default([]),
  tags: z.array(TagSchema).default([]),
  assets: z.array(AssetSchema).default([]),
  attachments: z.array(AttachmentSchema).default([]),
  snapshots: z.array(SnapshotSchema).default([]),
  savedSearches: z.array(SavedSearchSchema).default([]),
  templates: z.array(NoteTemplateSchema).default([]),
  tasks: z.array(TaskSchema).default([]),
  taskNoteLinks: z.array(TaskNoteLinkSchema).default([]),
  courseTerms: z.array(CourseTermSchema).default([]),
});
export type Library = z.infer<typeof LibrarySchema>;

// ---------------------------------------------------------------------------
// AI structured outputs
// ---------------------------------------------------------------------------

/**
 * Mind map produced by an LLM. Constrained hard on purpose: a model that
 * invents an edge to a node id that does not exist should fail validation
 * rather than render a broken graph.
 */
export const MindMapSchema = z
  .object({
    title: z.string().min(1),
    nodes: z
      .array(
        z.object({
          id,
          label: z.string().min(1),
          note: z.string().optional(),
          group: z.string().optional(),
        }),
      )
      .min(1),
    edges: z
      .array(z.object({ from: id, to: id, label: z.string().optional() }))
      .default([]),
  })
  .superRefine((map, ctx) => {
    const known = new Set(map.nodes.map((node) => node.id));
    for (const [index, edge] of map.edges.entries()) {
      for (const end of ['from', 'to'] as const) {
        if (!known.has(edge[end])) {
          ctx.addIssue({
            code: 'custom',
            path: ['edges', index, end],
            message: `edge points at unknown node "${edge[end]}"`,
          });
        }
      }
    }
  });
export type MindMap = z.infer<typeof MindMapSchema>;

/** A cloze deletion, in Anki's own notation. Whether one is present is what
 * decides if a card can stand without a back. */
export const CLOZE_DELETION = /\{\{c\d+::[^}]*\}\}/;

export const FlashcardSchema = z.object({
  id,
  kind: z.enum(['basic', 'cloze']).default('basic'),
  front: z.string().min(1),
  /**
   * Empty is legal, and only for a cloze card.
   *
   * The back of a cloze note is Anki's "Extra" field — an optional aside shown
   * after the reveal, not the answer, because the answer is the text the
   * deletion hides. Requiring it here rejected whole decks over a card the
   * model was right to leave blank. `answerable` below is the check that
   * actually matters.
   */
  back: z.string().default(''),
  hint: z.string().optional(),
  tags: z.array(z.string()).default([]),
});
export type Flashcard = z.infer<typeof FlashcardSchema>;

/** A card nobody can answer: no deletion on the front and nothing on the back. */
export function answerable(card: { front: string; back: string }): boolean {
  return CLOZE_DELETION.test(card.front) || card.back.trim().length > 0;
}

export const FlashcardDeckSchema = z.object({
  title: z.string().min(1),
  cards: z
    .array(FlashcardSchema)
    .min(1)
    .superRefine((cards, ctx) => {
      for (const [index, card] of cards.entries()) {
        if (!answerable(card)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'back'],
            message: 'a card with no cloze deletion needs a back',
          });
        }
      }
    }),
});
export type FlashcardDeck = z.infer<typeof FlashcardDeckSchema>;

export const PodcastScriptSchema = z.object({
  title: z.string().min(1),
  mode: z.enum(['narrator', 'dialogue']).default('narrator'),
  segments: z
    .array(
      z.object({
        /** Speaker label; `narrator` mode uses a single speaker throughout. */
        speaker: z.string().default('narrator'),
        text: z.string().min(1),
      }),
    )
    .min(1),
});
export type PodcastScript = z.infer<typeof PodcastScriptSchema>;

/**
 * A block-level rewrite proposal. The editor renders these as a diff and the
 * user accepts or rejects each one — the model never writes straight into a
 * note (PRD §4, principle 4).
 */
export const RewriteProposalSchema = z.object({
  blocks: z
    .array(
      z.object({
        /** Index into the note's top-level `doc.content`. */
        index: z.number().int().nonnegative(),
        action: z.enum(['replace', 'insert', 'remove']),
        node: DocNodeSchema.optional(),
        rationale: z.string().optional(),
      }),
    )
    .default([]),
});
export type RewriteProposal = z.infer<typeof RewriteProposalSchema>;

// ---------------------------------------------------------------------------
// AI wire shapes
//
// What a model is actually asked to emit, as opposed to what the app then
// works with. Models are reliable at Markdown and unreliable at ProseMirror
// JSON, so every one of these speaks Markdown and `src/lib/ai/` converts. The
// schemas above stay the app-facing contract; these are the trust boundary.
// ---------------------------------------------------------------------------

export const AiRewriteResponseSchema = z.object({
  blocks: z
    .array(
      z.object({
        /** Index into the numbered block list the prompt showed the model. */
        index: z.number().int().nonnegative(),
        action: z.enum(['replace', 'insert', 'remove']),
        /** Absent for `remove`; required for the other two, checked below. */
        markdown: z.string().optional(),
        rationale: z.string().max(400).optional(),
      }),
    )
    .superRefine((blocks, ctx) => {
      for (const [index, block] of blocks.entries()) {
        if (block.action !== 'remove' && !block.markdown?.trim()) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'markdown'],
            message: `"${block.action}" needs replacement text`,
          });
        }
      }
    })
    .default([]),
  /** One line the diff panel shows above the blocks. */
  summary: z.string().max(400).optional(),
});
export type AiRewriteResponse = z.infer<typeof AiRewriteResponseSchema>;

export const AiSynthesisResponseSchema = z.object({
  title: z.string().min(1).max(200),
  markdown: z.string().min(1),
});
export type AiSynthesisResponse = z.infer<typeof AiSynthesisResponseSchema>;

/**
 * Cards as a model emits them: no ids.
 *
 * `FlashcardSchema` requires one, and asking a model for unique identifiers
 * across thirty objects is asking for the one duplicate that makes two cards
 * share a row in the review list. `src/lib/ai/flashcards.ts` mints them
 * instead, which is also what makes a card the user edited keep its identity.
 *
 * Deliberately more permissive than `FlashcardDeckSchema`: an unanswerable card
 * is dropped by `requestFlashcards` rather than rejected here, because one card
 * the model fumbled should cost one card and not the other twenty-nine. What
 * that function returns is then a deck the strict schema accepts.
 */
export const AiFlashcardsResponseSchema = z.object({
  title: z.string().min(1).max(200),
  cards: z
    .array(FlashcardSchema.omit({ id: true }))
    .min(1)
    .max(200),
});
export type AiFlashcardsResponse = z.infer<typeof AiFlashcardsResponseSchema>;

/**
 * Mind maps and podcast scripts need no separate wire shape: `MindMapSchema`
 * and `PodcastScriptSchema` are already exactly what the prompt asks for, and
 * the mind map's edge check is the validation that matters most on the way in.
 * A second near-identical schema would only be somewhere for the two to drift.
 */
export const AiMindMapResponseSchema = MindMapSchema;

/**
 * The Mermaid diagram types that survive as *drawings*.
 *
 * `mermaid-to-excalidraw` turns flowcharts and sequence diagrams into real
 * Excalidraw elements; every other type it renders to a raster image and drops
 * into the scene as a single `image` element. An image cannot be edited,
 * rearranged or recoloured afterwards, which is the whole reason for going
 * through Excalidraw rather than rendering Mermaid ourselves.
 *
 * Measured, not taken on trust: Excalidraw's own dialog claims class diagrams
 * are supported, and in 2.2.2 they are not — a class diagram rasterises like a
 * gantt chart. Verify against the converter before adding a type here.
 *
 * This enum is only the first guard. `mermaidToDrawing` checks the property
 * that actually matters — that the scene came back editable — because a model
 * can label a gantt chart "flowchart" and this would not notice.
 */
export const DIAGRAM_KINDS = ['flowchart', 'sequence'] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

/**
 * Unlike a mind map, the model's answer here is not itself the artefact: the
 * Mermaid source is an intermediate the converter still has to accept. This
 * schema is the first of two gates — it checks the envelope, and
 * `mermaidToDrawing` is the one that decides whether the diagram is real.
 */
export const AiDiagramResponseSchema = z.object({
  title: z.string().trim().min(1).max(120),
  kind: z.enum(DIAGRAM_KINDS),
  mermaid: z.string().trim().min(1).max(8_000),
});
export type AiDiagramResponse = z.infer<typeof AiDiagramResponseSchema>;

/**
 * A word from the note, defined.
 *
 * `term` comes back separately from what was selected because what was
 * selected is rarely the headword: a student double-clicks "syllogismes" and
 * wants the box to say "syllogisme". The model returns the lemma, and the
 * callout is titled with it.
 *
 * `inContext` is the reason this is worth asking a model rather than a
 * dictionary — the same word means different things in a maths lecture and a
 * law one, and the note is what says which. It is optional because a term used
 * in its ordinary sense has nothing to add, and a sentence written to fill the
 * field would be a sentence the student has to read and discard.
 *
 * `uncertain` is first-class for the reason `AiTaskCheckResponseSchema` gives
 * `unclear`: a model asked to define a term it does not know will invent one,
 * and a made-up definition pasted into revision notes is the worst outcome
 * this feature has. It defaults to `false` so a small model that omits the
 * field still parses — the flag is a model's chance to warn, not a promise
 * that an unflagged definition is right.
 */
export const AiDefinitionResponseSchema = z.object({
  term: z.string().trim().min(1).max(120),
  definition: z.string().trim().min(1).max(600),
  inContext: z.string().trim().max(400).optional(),
  uncertain: z.boolean().default(false),
});
export type AiDefinitionResponse = z.infer<typeof AiDefinitionResponseSchema>;

/**
 * A model's review of a course's vocabulary. Every field is a proposal the
 * student ticks or leaves — nothing here reaches the course until they do.
 *
 * `corrections` fixes a spelling the notes use (an accent dropped at lecture
 * speed, a recurring typo); `terms` adds words the course will need that the
 * notes do not yet contain, usually from a pasted syllabus; `acronyms` offers
 * expansions, which become abbreviations rather than vocabulary because
 * "ATP" completing to "ATP" helps nobody.
 */
export const AiVocabularyResponseSchema = z.object({
  corrections: z
    .array(
      z.object({
        from: z.string().trim().min(1).max(MAX_COURSE_TERM_LENGTH),
        to: z.string().trim().min(1).max(MAX_COURSE_TERM_LENGTH),
        reason: z.string().trim().max(200).optional(),
      }),
    )
    .max(100)
    .default([]),
  terms: z
    .array(z.object({ term: z.string().trim().min(1).max(MAX_COURSE_TERM_LENGTH) }))
    .max(100)
    .default([]),
  acronyms: z
    .array(
      z.object({
        acronym: z.string().trim().min(1).max(20),
        expansion: z.string().trim().min(1).max(120),
      }),
    )
    .max(50)
    .default([]),
});
export type AiVocabularyResponse = z.infer<typeof AiVocabularyResponseSchema>;

/**
 * Corrections to one paragraph: the words a spellchecker cannot catch
 * because they are real words in the wrong place ("their" for "there"), plus
 * ordinary misspellings. `original` must be text that occurs in the
 * paragraph verbatim — the dialog finds it there before offering it, and
 * drops any it cannot find.
 */
export const AiProofreadResponseSchema = z.object({
  corrections: z
    .array(
      z.object({
        original: z.string().min(1).max(200),
        replacement: z.string().max(200),
        reason: z.string().trim().max(200).optional(),
      }),
    )
    .max(40)
    .default([]),
});
export type AiProofreadResponse = z.infer<typeof AiProofreadResponseSchema>;
export const AiPodcastResponseSchema = PodcastScriptSchema;

/**
 * A plan for a task, as a model emits it.
 *
 * `dueDate` is a calendar day and not an instant, deliberately. A model told
 * "today is the 16th" and asked for ISO instants returns `2026-08-18T00:00:00Z`,
 * which is the 17th in half the world — the same trap the recurrence engine
 * avoids by doing its arithmetic in local time. The day is unambiguous; the
 * hour is `src/lib/ai/taskAssist.ts`'s to choose, from the parent's own.
 */
export const AiTaskBreakdownResponseSchema = z.object({
  subtasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        details: z.string().max(2_000).optional(),
        /** `YYYY-MM-DD`, or absent when the step has no day of its own. */
        dueDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        priority: TaskPrioritySchema.optional(),
      }),
    )
    .max(20),
});
export type AiTaskBreakdownResponse = z.infer<typeof AiTaskBreakdownResponseSchema>;

/**
 * Links a model proposes between notes that have none.
 *
 * Notes are named by their position in the list the prompt showed, not by id:
 * a model copies a two-digit number reliably and a twenty-character id badly,
 * and an index that is out of range is trivially caught where a plausible
 * wrong id is not. `src/lib/ai/linkSuggestions.ts` turns positions back into
 * notes and throws away anything that does not survive the trip.
 */
export const AiLinkSuggestionsResponseSchema = z.object({
  links: z
    .array(
      z.object({
        from: z.number().int().nonnegative(),
        to: z.number().int().nonnegative(),
        /** One sentence the student reads before deciding. */
        reason: z.string().trim().min(1).max(300),
      }),
    )
    .max(60),
});
export type AiLinkSuggestionsResponse = z.infer<typeof AiLinkSuggestionsResponseSchema>;

/**
 * What a lecture's transcript holds that the notes do not (plan §4 item 4).
 *
 * `said` and `note` are positions in the two lists one prompt showed, for the
 * reason link suggestions use positions. The transcript is whatever anyone in
 * the room said, so every string is bounded and none is ever read as markup.
 */
export const AiLectureReviewResponseSchema = z.object({
  missed: z
    .array(
      z.object({
        /** The block it follows. Ignored for an empty note, which has none. */
        note: z.number().int().nonnegative().nullable().default(null),
        said: z.number().int().nonnegative(),
        text: z.string().trim().min(1).max(600),
      }),
    )
    .max(20)
    .default([]),
  stressed: z
    .array(
      z.object({
        said: z.number().int().nonnegative(),
        /** Copied from the transcript, so it can be found there. */
        quote: z.string().trim().min(1).max(600),
      }),
    )
    .max(20)
    .default([]),
  tasks: z
    .array(
      z.object({
        said: z.number().int().nonnegative(),
        title: z.string().trim().min(1).max(200),
        kind: z.enum(['deadline', 'reading']).catch('deadline'),
        /** A calendar day: an instant from a model is a timezone bug. The prompt
         * asks for an empty string when no day was said, which reads as none. */
        due: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .catch(null),
      }),
    )
    .max(20)
    .default([]),
});
export type AiLectureReviewResponse = z.infer<typeof AiLectureReviewResponseSchema>;

/**
 * Whether the notes suggest a task is finished.
 *
 * `unclear` is a first-class answer rather than a failure: notes that say
 * nothing about the essay are the common case, and a model forced to choose
 * between "done" and "not done" will invent a reason for one of them.
 */
export const AiTaskCheckResponseSchema = z.object({
  verdict: z.enum(['done', 'partly', 'notDone', 'unclear']),
  summary: z.string().trim().min(1).max(600),
  /** What in the notes says so. Quoted, so the claim can be checked. */
  evidence: z
    .array(
      z.object({
        noteTitle: z.string().max(200),
        quote: z.string().trim().min(1).max(400),
      }),
    )
    .max(6)
    .default([]),
});
export type AiTaskCheckResponse = z.infer<typeof AiTaskCheckResponseSchema>;
