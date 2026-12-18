/**
 * MCP tool implementations.
 *
 * Each handler validates its own arguments and then delegates to a command —
 * it never reaches for an adapter directly. Note what is *not* here: no purge,
 * empty-Trash, or permanent delete. Recoverable Trash is the hard boundary, so
 * no agent can destroy a student's notes (PRD §5.7).
 */
import { z } from 'zod';
import i18n from '@/lib/i18n';
import {
  cancelledIfRequested,
  createNoteCommand,
  createCourseCommand,
  ensureTagCommand,
  exportNotesCommand,
  fail,
  listCoursesCommand,
  listSectionsCommand,
  listTagsCommand,
  ok,
  organizeNotesCommand,
  queryNotesCommand,
  readNoteCommand,
  coeditOpenNoteCommand,
  updateNoteCommand,
  updateTagCommand,
  type CommandContext,
  type CommandResult,
} from '@/lib/commands';
import {
  archiveNotesCommand,
  mergeNotesCommand,
  restoreNotesCommand,
  trashNotesCommand,
} from '@/lib/commands/bulkCommands';
import {
  completeTaskCommand,
  createTaskCommand,
  linkTaskToNoteCommand,
  listTasksCommand,
  restoreTasksCommand,
  trashTasksCommand,
  updateTaskCommand,
} from '@/lib/commands/taskCommands';
import { storage } from '@/lib/adapters';
import { joinPath } from '@/lib/commands/backupCommands';
import {
  attachmentTextCommand,
  listAttachmentsCommand,
  listSnapshotsCommand,
  readSnapshotCommand,
} from '@/lib/commands/readCommands';
import { defineTermCommand } from '@/lib/commands/defineCommands';
import { findMentionsCommand, linkMentionsCommand } from '@/lib/commands/graphCommands';
import { findRelatedForToolCommand } from '@/lib/commands/relatedCommands';
import { reviewLectureForToolCommand } from '@/lib/commands/reviewCommands';
import { synthesizeNotesCommand } from '@/lib/commands/aiCommands';
import {
  insertDiagramCommand,
  insertMindMapCommand,
  proposeDiagramCommand,
  proposeFlashcardsCommand,
  proposeMindMapCommand,
  saveFlashcardsToNoteCommand,
} from '@/lib/commands/studyCommands';
import {
  proposeImageDrawingCommand,
  insertImageDrawingCommand,
} from '@/lib/commands/imageDrawingCommands';
import { inlineImages } from '@/lib/notes/imageTargets';
import { estimateTokens, MAX_AI_SOURCES, IMAGE_INPUT_TOKENS } from '@/lib/ai';
import {
  NoteDocSchema,
  type Attachment,
  RECURRENCE_FREQS,
  TAG_NAMESPACES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type AgentToolName,
  type Note,
  type Task,
  overBounds,
  TOOL_CALL_BOUNDS,
} from '@/lib/schema';
import { parseQuery, resolveQuery } from '@/lib/search/query';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore } from '@/lib/state/uiStore';
import { docToMarkdown, markdownToDoc } from '@/editor/markdown';
import { toolParameters, type JsonSchema } from './jsonSchema';

type Handler = (
  args: unknown,
  context: CommandContext,
) => Promise<CommandResult<unknown>>;

const ListNotesArgs = z.object({
  courseId: z.string().optional(),
  scope: z.enum(['live', 'archived', 'trashed']).default('live'),
  limit: z.number().int().positive().max(500).default(100),
  offset: z.number().int().nonnegative().default(0),
});

const VersionedNoteArgs = z.object({
  noteId: z.string().min(1),
  baseUpdatedAt: z.string().datetime(),
});

const VersionedNotesArgs = z.object({
  notes: z.array(VersionedNoteArgs).min(1).max(500),
});

const MergeNotesArgs = VersionedNotesArgs.extend({
  title: z.string().max(500).optional(),
  sourceFate: z.enum(['keep', 'archive', 'trash']).default('keep'),
}).refine((value) => value.notes.length >= 2, {
  message: 'choose at least two notes to merge',
  path: ['notes'],
});

const SearchArgs = z.object({
  semantic: z.boolean().optional(),
  query: z.string().min(1),
  limit: z.number().int().positive().max(200).default(50),
});

const ReadNoteArgs = z.object({
  noteId: z.string().min(1),
  /** `json` gives the document tree; `markdown` gives rendered text. */
  format: z.enum(['json', 'markdown', 'blocks', 'both']).default('both'),
});

const NoteBlockPatchArgs = z
  .object({
    index: z.number().int().nonnegative(),
    action: z.enum(['insert', 'replace', 'remove']),
    markdown: z.string().optional(),
  })
  .superRefine((patch, ctx) => {
    if (patch.action !== 'remove' && !patch.markdown?.trim()) {
      ctx.addIssue({
        code: 'custom',
        path: ['markdown'],
        message: `${patch.action} requires markdown`,
      });
    }
  });

const CreateNoteFields = z.object({
  title: z.string().max(500).optional(),
  courseId: z.string().optional(),
  sectionId: z.string().optional(),
  /** Markdown is the friendlier input for an agent; the server converts. */
  markdown: z.string().optional(),
  /** Structured editor document for lossless callers. */
  doc: NoteDocSchema.optional(),
  /** Copy an existing note without sending its unchanged body through a model. */
  copyFrom: VersionedNoteArgs.optional(),
  /** New Markdown inserted before a copied document. */
  prependMarkdown: z.string().optional(),
  /** New Markdown inserted after a copied document. */
  appendMarkdown: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const CreateNoteArgs = CreateNoteFields.refine(
  (value) => value.markdown === undefined || value.doc === undefined,
  {
    message: 'supply markdown or doc, not both',
  },
)
  .refine(
    (value) =>
      value.copyFrom === undefined ||
      (value.markdown === undefined && value.doc === undefined),
    { message: 'copyFrom cannot be combined with markdown or doc' },
  )
  .refine(
    (value) =>
      (value.prependMarkdown === undefined && value.appendMarkdown === undefined) ||
      value.copyFrom !== undefined,
    { message: 'prependMarkdown and appendMarkdown require copyFrom' },
  );

const UpdateNoteArgs = z
  .object({
    noteId: z.string().min(1),
    /** Required optimistic-concurrency token returned by read/list/search. */
    baseUpdatedAt: z.string().datetime(),
    title: z.string().max(500).optional(),
    markdown: z.string().optional(),
    doc: NoteDocSchema.optional(),
    /** New Markdown inserted before the existing document without replacing it. */
    prependMarkdown: z.string().optional(),
    /** New Markdown inserted after the existing document without replacing it. */
    appendMarkdown: z.string().optional(),
    /** Top-level block edits indexed against a `read_note` blocks response. */
    patches: z.array(NoteBlockPatchArgs).min(1).max(500).optional(),
    courseId: z.string().nullable().optional(),
    sectionId: z.string().nullable().optional(),
    archived: z.boolean().optional(),
  })
  .refine((value) => value.markdown === undefined || value.doc === undefined, {
    message: 'supply markdown or doc, not both',
  })
  .refine(
    (value) =>
      (value.prependMarkdown === undefined &&
        value.appendMarkdown === undefined &&
        value.patches === undefined) ||
      (value.markdown === undefined && value.doc === undefined),
    { message: 'delta body edits cannot be combined with markdown or doc' },
  )
  // An update that changes nothing still writes a version. GLM 5.3 sent one
  // with the line it meant to append left out, and was told it succeeded.
  .refine(
    (value) =>
      [
        value.title,
        value.markdown,
        value.doc,
        value.prependMarkdown,
        value.appendMarkdown,
        value.patches,
        value.courseId,
        value.sectionId,
        value.archived,
      ].some((field) => field !== undefined),
    {
      message:
        'nothing to change: pass the edit itself — appendMarkdown, prependMarkdown, patches, markdown, title, or a move',
    },
  );

const TagRenameArgs = z
  .object({
    tagId: z.string().min(1),
    name: z.string().trim().min(1).max(100),
    namespace: z.enum(TAG_NAMESPACES).nullable(),
  })
  // Models keep a tag as the student wrote it, namespace and all, and name the
  // namespace too: the tag came out as `topic:topic:thermodynamics`.
  .transform((rename) => {
    const prefix = `${rename.namespace}:`;
    const name = rename.name.startsWith(prefix)
      ? rename.name.slice(prefix.length).trim()
      : rename.name;
    return { ...rename, name: name || rename.name };
  });

/** One note or a list of them. "Tag everything I still have to revise" is one
 * instruction, and charging an agent a call and a round trip per note turned
 * it into a run that hit its ceiling halfway down the list. The single-note
 * form stays exactly as it was, because paired clients already send it. */
const ManageTagsArgs = z
  .object({
    noteId: z.string().min(1).optional(),
    baseUpdatedAt: z.string().datetime().optional(),
    notes: z.array(VersionedNoteArgs).max(500).optional(),
    add: z.array(z.string()).default([]),
    remove: z.array(z.string()).default([]),
    rename: z.array(TagRenameArgs).default([]),
  })
  // A rename is global — every note with the tag shows the new name — so it
  // alone may name no notes (or `notes: []`). Adding or removing always needs
  // at least one note: an empty change reported as done is what models loop on.
  .refine(
    (value) => {
      const single = value.noteId !== undefined && value.baseUpdatedAt !== undefined;
      const targets = single || (value.notes?.length ?? 0) > 0;
      return value.add.length > 0 || value.remove.length > 0
        ? targets
        : value.rename.length > 0;
    },
    {
      message:
        'nothing to change, or no notes to change: add or remove tags on notes [{noteId, baseUpdatedAt}] from a read, list or search (or noteId with baseUpdatedAt), or rename [{tagId, name, namespace}]; only a rename may omit the notes',
    },
  );

/**
 * `manage_tags` as the in-app agent is shown it: one form, and both arrays of
 * objects required. Measured on Mistral, GLM 5.3 and GLM 5.3 Flash left an
 * optional array of objects out of every call (three of three) and put it in
 * every call once it was required (three of three), whatever the description
 * said — `notes` first, then `rename`. Either may be `[]`. MCP clients keep
 * the full shape above, which the handler parses either way.
 */
const AgentManageTagsArgs = z.object({
  notes: z.array(VersionedNoteArgs).max(500),
  add: z.array(z.string()).optional(),
  remove: z.array(z.string()).optional(),
  rename: z.array(TagRenameArgs),
});

const ArchiveNotesArgs = VersionedNotesArgs.extend({
  archived: z.boolean().default(true),
});

const CreateCourseArgs = z.object({
  name: z.string().min(1).max(200),
  professor: z.string().max(200).optional(),
  semester: z.string().max(100).optional(),
});

const ExportNotesArgs = z.object({
  noteIds: z.array(z.string().min(1)).min(1).max(500),
  format: z.enum(['markdown', 'html', 'pdf', 'docx']),
  fileName: z.string().min(1).max(200).optional(),
  /** Accepted for one release only so callers receive an actionable refusal. */
  destination: z.string().min(1).optional(),
  layout: z.enum(['combined', 'separate']).default('combined'),
  includeToc: z.boolean().default(true),
});

const OrganizeArgs = z
  .object({
    createSection: z
      .object({
        courseId: z.string().min(1),
        name: z.string().trim().min(1).max(200),
      })
      .optional(),
    moves: z
      .array(
        z.object({
          noteId: z.string().min(1),
          baseUpdatedAt: z.string().datetime(),
          courseId: z.string().nullable(),
          sectionId: z.string().nullable(),
        }),
      )
      .max(500)
      .default([]),
  })
  .refine((value) => value.createSection !== undefined || value.moves.length > 0, {
    message: 'createSection or at least one move is required',
  });

/** The issues stay in `details`; the first few also go in the message, which
 * is the line a model reads. "invalid arguments" alone told GLM nothing, and
 * it resent the same call until the run was stopped. */
export function invalidArguments(issues: z.ZodIssue[]): CommandResult<never> {
  const said = issues
    .slice(0, 3)
    .map((issue) => {
      const where = issue.path.join('.');
      // Zod 4 words a missing argument as a type error ("expected string,
      // received undefined"); "Required" is what a model acts on.
      const message =
        issue.code === 'invalid_type' && /received undefined$/.test(issue.message)
          ? 'Required'
          : issue.message;
      // The one argument a model cannot make up, and the one it leaves out.
      if (issue.path.at(-1) === 'baseUpdatedAt') {
        return `${where}: ${message} — pass the updatedAt you were given when you last read, listed or changed it, exactly as it was written`;
      }
      if (issue.path.at(-1) === 'attachmentId') {
        return `${where}: ${message} — call list_annotations on the note for its attachments’ ids`;
      }
      return where ? `${where}: ${message}` : message;
    })
    .join('; ');
  return fail(
    'invalid_input',
    said ? `invalid arguments — ${said}` : 'invalid arguments',
    issues,
  );
}

const ListTasksArgs = z.object({
  status: z.array(z.enum(TASK_STATUSES)).optional(),
  courseId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  /** Tasks linked to this note, by a manual link or an inline chip. */
  noteId: z.string().optional(),
  dueBefore: z.string().datetime({ offset: true }).optional(),
  /** `trashed` lists recoverable Trash; there is no way to empty it from here. */
  scope: z.enum(['live', 'trashed', 'all']).default('live'),
  sort: z.enum(['due', 'created', 'updated', 'priority', 'manual']).default('due'),
  limit: z.number().int().positive().max(500).default(200),
  offset: z.number().int().nonnegative().default(0),
});

const RecurrenceArgs = z.object({
  freq: z.enum(RECURRENCE_FREQS),
  interval: z.number().int().min(1).max(52).default(1),
  weekdays: z.array(z.number().int().min(0).max(6)).default([]),
});

/**
 * A task time as a client can actually know it. An instant with an offset is
 * taken as given; a bare date is local midnight, which is how NotaBene spells
 * all-day; a time with no offset is local. Without the last two a model had to
 * guess the student's offset for each date — DST moves it — and wrote
 * "end of day" as 23:59Z, which in Paris is already tomorrow.
 */
const TaskTimeArg = z
  .union([
    z.string().datetime({ offset: true }),
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/),
  ])
  .describe(
    'A date (2026-10-05, all day) or a local time without offset (2026-10-05T14:00), both in the student’s time zone; or an instant with an explicit offset.',
  )
  .transform((value, context) => {
    // Stored as UTC so due dates compare as instants when compared as text
    // (`list_tasks`'s `dueBefore`, the reminder sweep, sorting).
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(value)) return new Date(value).toISOString();
    const [day, time = '00:00'] = value.split('T');
    const [year, month, date] = day!.split('-').map(Number);
    const [hours, minutes, seconds = 0] = time.split(':').map(Number);
    const local = new Date(
      year!,
      month! - 1,
      date!,
      hours!,
      minutes!,
      Math.floor(seconds),
    );
    // `new Date` rolls 2026-02-30 into March rather than refusing it.
    if (
      Number.isNaN(local.getTime()) ||
      local.getDate() !== date ||
      local.getMonth() !== month! - 1
    ) {
      context.addIssue({
        code: 'custom',
        message: `${value} is not a real date`,
      });
      return z.NEVER;
    }
    return local.toISOString();
  });

const CreateTaskArgs = z.object({
  title: z.string().trim().min(1).max(500),
  details: z.string().max(10_000).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  courseId: z.string().nullable().optional(),
  /** Makes this a subtask. Depth is one level; a subtask of a subtask is refused. */
  parentId: z.string().nullable().optional(),
  dueAt: TaskTimeArg.nullable().optional(),
  remindAt: TaskTimeArg.nullable().optional(),
  recurrence: RecurrenceArgs.nullable().optional(),
  /** Notes to link the new task to. */
  noteIds: z.array(z.string()).max(100).optional(),
});

const UpdateTaskArgs = z
  .object({
    taskId: z.string().min(1),
    /** Optimistic-concurrency guard. Pass the `updatedAt` you read. */
    baseUpdatedAt: z.string().datetime({ offset: true }).optional(),
    title: z.string().trim().min(1).max(500).optional(),
    details: z.string().max(10_000).optional(),
    prependDetails: z.string().max(10_000).optional(),
    appendDetails: z.string().max(10_000).optional(),
    status: z.enum(TASK_STATUSES).optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    courseId: z.string().nullable().optional(),
    parentId: z.string().nullable().optional(),
    dueAt: TaskTimeArg.nullable().optional(),
    remindAt: TaskTimeArg.nullable().optional(),
    recurrence: RecurrenceArgs.nullable().optional(),
    /**
     * Move to recoverable Trash, or restore from it. Folded in here rather than
     * given its own pair of tools so there is no shape on this surface that
     * resembles a delete — Trash is the hard boundary, and it cannot be emptied
     * from outside the app.
     */
    trashed: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.details === undefined ||
      (value.prependDetails === undefined && value.appendDetails === undefined),
    { message: 'details cannot be combined with prependDetails or appendDetails' },
  );

const CompleteTaskArgs = z.object({
  taskId: z.string().min(1),
  baseUpdatedAt: z.string().datetime({ offset: true }).optional(),
  /** `false` reopens a completed task. */
  done: z.boolean().default(true),
});

const LinkTaskNoteArgs = z.object({
  taskId: z.string().min(1),
  noteId: z.string().min(1),
  linked: z.boolean().default(true),
});

const ListAnnotationsArgs = z.object({
  noteId: z.string().min(1),
});

const ReadAttachmentArgs = z.object({
  noteId: z.string().min(1),
  attachmentId: z.string().min(1),
  /** Character offset to start from; pass the previous call's `nextOffset`. */
  offset: z.number().int().nonnegative().default(0),
  maxChars: z.number().int().min(1_000).max(60_000).default(20_000),
});

const ListVersionsArgs = z.object({
  noteId: z.string().min(1),
  limit: z.number().int().positive().max(100).default(30),
});

const ReadVersionArgs = z.object({
  noteId: z.string().min(1),
  versionId: z.string().min(1),
  format: z.enum(['markdown', 'blocks']).default('markdown'),
});

export const DefineArgs = z.object({
  term: z.string().trim().min(1).max(120),
  /** The passage the term appears in; it decides which sense is meant. */
  context: z.string().max(20_000).default(''),
  noteTitle: z.string().max(300).default(''),
});

const SourceNoteIds = z.array(z.string().min(1)).min(1).max(MAX_AI_SOURCES);

export const GenerateFlashcardsArgs = z.object({
  noteIds: SourceNoteIds,
  style: z.enum(['basic', 'cloze', 'mixed']).default('mixed'),
  count: z.number().int().min(1).max(40).default(12),
  /** The note the deck is appended to, as a self-test section. */
  target: VersionedNoteArgs,
});

export const SynthesizeNotesArgs = z.object({
  noteIds: SourceNoteIds,
  /** Saves the second call that only renamed what the first had just written. */
  title: z.string().trim().min(1).max(500).optional(),
  style: z
    .enum(['summary', 'revision', 'outline', 'qa', 'glossary', 'custom'])
    .default('summary'),
  /** The brief for the `custom` style. */
  instructions: z.string().max(2_000).optional(),
});

export const VisualizeNoteArgs = VersionedNoteArgs.extend({
  kind: z.enum(['mindmap', 'diagram']).default('mindmap'),
  /** Inline image asset id from read_note.images, not an attachment id. */
  imageAssetId: z.string().min(1).optional(),
  imageOccurrence: z.number().int().nonnegative().max(1_000).default(0),
  placement: z.enum(['after', 'replace']).default('after'),
});

const FindMentionsArgs = z.object({
  /** Keep mentions with either end among these notes. */
  noteIds: z.array(z.string().min(1)).max(500).optional(),
  /** Keep mentions whose source note is in this course. */
  courseId: z.string().min(1).optional(),
  limit: z.number().int().positive().max(500).default(100),
});

const FindRelatedArgs = z.object({
  noteId: z.string().min(1),
  /** Keep only related notes in this course. */
  courseId: z.string().min(1).optional(),
  /** Keep only related notes among these. */
  noteIds: z.array(z.string().min(1)).max(500).optional(),
  limit: z.number().int().positive().max(100).default(30),
});

export const ReviewLectureArgs = z.object({
  /** The lecture note: the one the student typed during the recording. */
  noteId: z.string().min(1),
  /** The recording to review against. Omitted: the newest one with a transcript. */
  attachmentId: z.string().min(1).optional(),
  /** What to look for. Omitted: all three. */
  kinds: z
    .array(z.enum(['missed', 'stressed', 'task']))
    .min(1)
    .max(3)
    .optional(),
});

const LinkMentionsArgs = z.object({
  links: z
    .array(
      z.object({
        /** The note that names the other one; it is the note that is edited. */
        sourceId: z.string().min(1),
        targetId: z.string().min(1),
        /** `sourceUpdatedAt` from find_mentions, or the source's updatedAt. */
        baseUpdatedAt: z.string().datetime(),
      }),
    )
    .min(1)
    .max(500),
});

/**
 * What each tool accepts, exactly as its handler parses it — the source the
 * in-app agent's native tool definitions are generated from, so they cannot
 * describe a field the handler would reject. `null` means no arguments.
 */
export const TOOL_ARGUMENT_SCHEMAS: Record<AgentToolName, z.ZodTypeAny | null> = {
  get_app_state: null,
  list_courses: null,
  list_tags: null,
  list_notes: ListNotesArgs,
  search_notes: SearchArgs,
  read_note: ReadNoteArgs,
  create_note: CreateNoteArgs,
  update_note: UpdateNoteArgs,
  merge_notes: MergeNotesArgs,
  trash_notes: VersionedNotesArgs,
  restore_notes: VersionedNotesArgs,
  archive_notes: ArchiveNotesArgs,
  manage_tags: ManageTagsArgs,
  create_course: CreateCourseArgs,
  export_notes: ExportNotesArgs,
  organize: OrganizeArgs,
  list_tasks: ListTasksArgs,
  create_task: CreateTaskArgs,
  update_task: UpdateTaskArgs,
  complete_task: CompleteTaskArgs,
  link_task_note: LinkTaskNoteArgs,
  list_annotations: ListAnnotationsArgs,
  read_attachment: ReadAttachmentArgs,
  list_versions: ListVersionsArgs,
  read_version: ReadVersionArgs,
  define: DefineArgs,
  generate_flashcards: GenerateFlashcardsArgs,
  synthesize_notes: SynthesizeNotesArgs,
  visualize_note: VisualizeNoteArgs,
  find_mentions: FindMentionsArgs,
  link_mentions: LinkMentionsArgs,
  find_related: FindRelatedArgs,
  review_lecture: ReviewLectureArgs,
};

/** Where the agent's definition is generated from a stricter schema than the
 * handler parses. Each entry must be a subset of what the handler accepts. */
const AGENT_PARAMETER_SCHEMAS: Partial<Record<AgentToolName, z.ZodTypeAny>> = {
  manage_tags: AgentManageTagsArgs,
  // GLM left the optional title out of every summary it wrote, and an agent's
  // note called "Untitled" is one the student has to go and find.
  create_note: CreateNoteFields.extend({ title: z.string().trim().min(1).max(500) }),
};

/** Every tool's parameters as JSON Schema, generated from the schemas above. */
export function agentToolParameters(): Record<AgentToolName, JsonSchema> {
  return Object.fromEntries(
    Object.entries({ ...TOOL_ARGUMENT_SCHEMAS, ...AGENT_PARAMETER_SCHEMAS }).map(
      ([name, schema]) => [name, toolParameters(schema)],
    ),
  ) as Record<AgentToolName, JsonSchema>;
}

export const TOOL_HANDLERS: Record<AgentToolName, Handler> = {
  async list_courses(_args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const courses = await listCoursesCommand();
    if (!courses.ok) return courses;
    const withSections = [];
    for (const course of courses.value) {
      const stopped = cancelledIfRequested<unknown>(context);
      if (stopped) return stopped;
      const sections = await listSectionsCommand(course.id);
      if (!sections.ok) return sections;
      withSections.push({ ...course, sections: sections.value });
    }
    return ok(withSections);
  },

  async list_tags(_args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    return listTagsCommand();
  },

  async list_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ListNotesArgs.safeParse(args ?? {});
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return queryNotesCommand({
      scope: parsed.data.scope,
      sort: 'updated',
      courseId: parsed.data.courseId,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
  },

  async search_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = SearchArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);

    // Same grammar the search box uses — one query language for humans and
    // agents alike.
    const [courses, tags] = await Promise.all([listCoursesCommand(), listTagsCommand()]);
    if (!courses.ok) return courses;
    if (!tags.ok) return tags;
    const resolved = resolveQuery(parseQuery(parsed.data.query), {
      courseIdByName: (name) =>
        courses.value.find((course) => course.name.toLowerCase() === name.toLowerCase())
          ?.id,
      tagIdByName: (namespace, name) =>
        tags.value.find(
          (tag) =>
            tag.namespace === namespace && tag.name.toLowerCase() === name.toLowerCase(),
        )?.id,
    });
    if (resolved.unresolvable) return ok([]);

    const { unresolvable: _unresolvable, ...query } = resolved;
    const { limit, semantic } = parsed.data;
    if (!semantic) return queryNotesCommand({ ...query, limit });
    return queryNotesCommand({ ...query, limit, pdfPages: true }, true);
  },

  async read_note(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ReadNoteArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);

    const [note, courses, tags] = await Promise.all([
      readNoteCommand(parsed.data.noteId),
      listCoursesCommand(),
      listTagsCommand(),
    ]);
    if (!note.ok) return note;
    if (!courses.ok) return courses;
    if (!tags.ok) return tags;

    return ok({
      id: note.value.id,
      title: note.value.title,
      course: courses.value.find((course) => course.id === note.value.courseId) ?? null,
      tags: tags.value.filter((tag) => note.value.tagIds.includes(tag.id)),
      courseId: note.value.courseId,
      sectionId: note.value.sectionId,
      tagIds: note.value.tagIds,
      updatedAt: note.value.updatedAt,
      // Present even in markdown/blocks mode, whose text can omit asset ids.
      images: inlineImages(note.value.doc).map(({ assetId, image }, index, images) => ({
        assetId,
        occurrence: images.slice(0, index).filter((entry) => entry.assetId === assetId)
          .length,
        caption: image.attrs?.caption ?? '',
        alt: image.attrs?.alt ?? '',
      })),
      doc:
        parsed.data.format === 'markdown' || parsed.data.format === 'blocks'
          ? undefined
          : note.value.doc,
      markdown:
        parsed.data.format === 'json' || parsed.data.format === 'blocks'
          ? undefined
          : docToMarkdown(note.value.doc),
      blocks:
        parsed.data.format === 'blocks'
          ? note.value.doc.content.map((node, index) => ({
              index,
              markdown: docToMarkdown({ type: 'doc', content: [node] }).trim(),
            }))
          : undefined,
    });
  },

  async create_note(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = CreateNoteArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);

    let source: Note | null = null;
    if (parsed.data.copyFrom) {
      const read = await readNoteCommand(parsed.data.copyFrom.noteId);
      if (!read.ok) return read;
      if (read.value.updatedAt !== parsed.data.copyFrom.baseUpdatedAt) {
        return fail('conflict', 'the note changed after it was read', {
          expectedUpdatedAt: parsed.data.copyFrom.baseUpdatedAt,
          actualUpdatedAt: read.value.updatedAt,
        });
      }
      source = read.value;
    }

    const tagIds: string[] =
      parsed.data.tags === undefined ? [...(source?.tagIds ?? [])] : [];
    for (const raw of parsed.data.tags ?? []) {
      const stopped = cancelledIfRequested<unknown>(context);
      if (stopped) return stopped;
      const [maybeNamespace, ...rest] = raw.split(':');
      const tag = await ensureTagCommand(
        rest.length > 0
          ? { namespace: maybeNamespace as never, name: rest.join(':') }
          : { name: raw },
        context,
      );
      if (!tag.ok) return tag;
      tagIds.push(tag.value.id);
    }

    const prefix = parsed.data.prependMarkdown
      ? markdownToDoc(parsed.data.prependMarkdown)
      : null;
    const suffix = parsed.data.appendMarkdown
      ? markdownToDoc(parsed.data.appendMarkdown)
      : null;
    const copiedDoc = source
      ? {
          type: 'doc' as const,
          content: [
            ...(prefix?.content ?? []),
            ...source.doc.content,
            ...(suffix?.content ?? []),
          ],
        }
      : undefined;

    return createNoteCommand(
      {
        title: parsed.data.title ?? source?.title,
        courseId: parsed.data.courseId ?? source?.courseId ?? null,
        sectionId: parsed.data.sectionId ?? source?.sectionId ?? null,
        doc:
          copiedDoc ??
          parsed.data.doc ??
          (parsed.data.markdown !== undefined
            ? markdownToDoc(parsed.data.markdown)
            : undefined),
        tagIds,
      },
      context,
    );
  },

  async update_note(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = UpdateNoteArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);

    const hasDeltaBodyEdit =
      parsed.data.prependMarkdown !== undefined ||
      parsed.data.appendMarkdown !== undefined ||
      parsed.data.patches !== undefined;
    const whole =
      parsed.data.doc ??
      (parsed.data.markdown !== undefined
        ? markdownToDoc(parsed.data.markdown)
        : undefined);
    // The note the student has open: the edit is merged with their typing
    // rather than refused for it (`docs/m3-coediting.md` §4).
    if (
      context.source === 'agent' &&
      (hasDeltaBodyEdit || whole || parsed.data.title !== undefined) &&
      useEditorStore.getState().note?.id === parsed.data.noteId
    ) {
      const merged = await coeditOpenNoteCommand(
        {
          noteId: parsed.data.noteId,
          baseUpdatedAt: parsed.data.baseUpdatedAt,
          title: parsed.data.title,
          body: hasDeltaBodyEdit
            ? {
                prependMarkdown: parsed.data.prependMarkdown,
                appendMarkdown: parsed.data.appendMarkdown,
                patches: parsed.data.patches,
              }
            : whole && { content: whole.content },
          courseId: parsed.data.courseId,
          sectionId: parsed.data.sectionId,
          archived: parsed.data.archived,
        },
        context,
      );
      if (merged) return merged;
    }
    const existing = hasDeltaBodyEdit ? await readNoteCommand(parsed.data.noteId) : null;
    if (existing && !existing.ok) return existing;
    const delta = existing?.ok
      ? applyDeltaContent(existing.value.doc.content, parsed.data)
      : null;
    if (delta && !delta.ok) return delta;
    const deltaDoc = delta?.ok
      ? { type: 'doc' as const, content: delta.value }
      : undefined;

    return updateNoteCommand(
      {
        noteId: parsed.data.noteId,
        baseUpdatedAt: parsed.data.baseUpdatedAt,
        title: parsed.data.title,
        courseId: parsed.data.courseId,
        sectionId: parsed.data.sectionId,
        archived: parsed.data.archived,
        doc: deltaDoc ?? whole,
      },
      context,
    );
  },

  async merge_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = MergeNotesArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const checked = await validateVersionedNotes(parsed.data.notes, context, 'live');
    if (!checked.ok) return checked;

    return mergeNotesCommand(
      {
        noteIds: parsed.data.notes.map((note) => note.noteId),
        baseUpdatedAtByNoteId: Object.fromEntries(
          parsed.data.notes.map((note) => [note.noteId, note.baseUpdatedAt]),
        ),
        title: parsed.data.title,
        sourceFate: parsed.data.sourceFate,
      },
      context,
    );
  },

  async trash_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = VersionedNotesArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const checked = await validateVersionedNotes(parsed.data.notes, context, 'live');
    if (!checked.ok) return checked;
    const versions = Object.fromEntries(
      parsed.data.notes.map((note) => [note.noteId, note.baseUpdatedAt]),
    );
    return trashNotesCommand(
      parsed.data.notes.map((note) => note.noteId),
      context,
      versions,
    );
  },

  async restore_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = VersionedNotesArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const checked = await validateVersionedNotes(parsed.data.notes, context, 'trashed');
    if (!checked.ok) return checked;
    const versions = Object.fromEntries(
      parsed.data.notes.map((note) => [note.noteId, note.baseUpdatedAt]),
    );
    return restoreNotesCommand(
      parsed.data.notes.map((note) => note.noteId),
      context,
      versions,
    );
  },

  async manage_tags(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ManageTagsArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);

    const single = parsed.data.notes === undefined;
    const targets =
      parsed.data.notes ??
      (parsed.data.noteId && parsed.data.baseUpdatedAt
        ? [{ noteId: parsed.data.noteId, baseUpdatedAt: parsed.data.baseUpdatedAt }]
        : []);
    // Every note is checked before any is written: a stale token in the tenth
    // note should not leave the first nine tagged.
    const checked = await validateVersionedNotes(targets, context, 'live');
    if (!checked.ok) return checked;

    // Tags are created and renamed once for the whole call, not once per note.
    const added: string[] = [];
    for (const raw of parsed.data.add) {
      const stopped = cancelledIfRequested<unknown>(context);
      if (stopped) return stopped;
      const [maybeNamespace, ...rest] = raw.split(':');
      const tag = await ensureTagCommand(
        rest.length > 0
          ? { namespace: maybeNamespace as never, name: rest.join(':') }
          : { name: raw },
        context,
      );
      if (!tag.ok) return tag;
      added.push(tag.value.id);
    }

    const tags = await listTagsCommand();
    if (!tags.ok) return tags;
    for (const rename of parsed.data.rename) {
      const stopped = cancelledIfRequested<unknown>(context);
      if (stopped) return stopped;
      const tag = tags.value.find((entry) => entry.id === rename.tagId);
      if (!tag) return fail('not_found', `no tag ${rename.tagId}`);
      const renamed = await updateTagCommand(
        {
          ...tag,
          name: rename.name,
          namespace: rename.namespace,
        },
        context,
      );
      if (!renamed.ok) return renamed;
    }

    const updated: Note[] = [];
    for (const note of checked.value) {
      const stopped = cancelledIfRequested<unknown>(context);
      if (stopped) return stopped;
      const tagIds = new Set(note.tagIds);
      for (const id of added) tagIds.add(id);
      for (const id of parsed.data.remove) tagIds.delete(id);
      const result = await updateNoteCommand(
        { noteId: note.id, baseUpdatedAt: note.updatedAt, tagIds: [...tagIds] },
        context,
      );
      if (!result.ok) return result;
      updated.push(result.value);
    }

    // The single-note form answers with the note, as it always has.
    return single && updated[0] ? ok(updated[0]) : ok({ changed: updated.length });
  },

  async archive_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ArchiveNotesArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const checked = await validateVersionedNotes(parsed.data.notes, context, 'live');
    if (!checked.ok) return checked;
    return archiveNotesCommand(
      parsed.data.notes.map((note) => note.noteId),
      parsed.data.archived,
      context,
    );
  },

  async find_mentions(args: unknown) {
    const parsed = FindMentionsArgs.safeParse(args ?? {});
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return findMentionsCommand(parsed.data);
  },

  async find_related(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = FindRelatedArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return findRelatedForToolCommand(parsed.data);
  },

  /** Propose-only: the review's findings, and nothing written. It spends the
   * student's key, which is why MCP asks for write access to call it. */
  async review_lecture(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ReviewLectureArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const result = await reviewLectureForToolCommand(parsed.data, {
      signal: context.signal,
      // As each call is made: a review that fails halfway has cost something.
      onUsage: context.onModelUsage,
    });
    return result;
  },

  async link_mentions(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = LinkMentionsArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return linkMentionsCommand(parsed.data.links, context);
  },

  async create_course(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = CreateCourseArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return createCourseCommand(parsed.data, context);
  },

  async export_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ExportNotesArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    if (parsed.data.destination !== undefined) {
      return fail(
        'invalid_input',
        'destination is no longer accepted; pass fileName to write inside Downloads/NotaBene exports',
      );
    }
    const fileName = parsed.data.fileName;
    if (!fileName) return fail('invalid_input', 'fileName is required');
    if (fileName.includes('/') || fileName.includes('\\')) {
      return fail('invalid_input', 'fileName must not contain a path separator');
    }
    const destination = joinPath(await storage.exportsDir(), fileName);
    return exportNotesCommand(parsed.data.noteIds, {
      format: parsed.data.format,
      destination,
      layout: parsed.data.layout,
      includeToc: parsed.data.includeToc,
      signal: context.signal,
    });
  },

  async list_tasks(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ListTasksArgs.safeParse(args ?? {});
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    // Due dates are stored as UTC and compared as text, so an offset has to
    // become the same instant in that form first. The native read does too.
    const { dueBefore } = parsed.data;
    return listTasksCommand(
      dueBefore === undefined
        ? parsed.data
        : { ...parsed.data, dueBefore: new Date(dueBefore).toISOString() },
      context,
    );
  },

  async create_task(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = CreateTaskArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return createTaskCommand(parsed.data, context);
  },

  async update_task(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = UpdateTaskArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);

    const { trashed, prependDetails, appendDetails, ...fields } = parsed.data;
    if (trashed !== undefined) {
      // Trash and restore are whole-task moves that cascade to subtasks, so
      // they go through their own commands rather than being patched in.
      const moved = trashed
        ? await trashTasksCommand([fields.taskId], context)
        : await restoreTasksCommand([fields.taskId], context);
      if (!moved.ok) return moved;
      // Nothing else to write: `{ trashed }` on its own is the whole request.
      if (Object.keys(fields).length === 1) return readTask(fields.taskId);
    }
    if (prependDetails !== undefined || appendDetails !== undefined) {
      const current = await readTask(fields.taskId);
      if (!current.ok) return current;
      fields.details = joinTaskDetails(
        prependDetails,
        current.value.details,
        appendDetails,
      );
    }
    return updateTaskCommand(fields, context);
  },

  async complete_task(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = CompleteTaskArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return completeTaskCommand(parsed.data, context);
  },

  async link_task_note(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = LinkTaskNoteArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return linkTaskToNoteCommand(parsed.data, context);
  },

  async organize(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = OrganizeArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    return organizeNotesCommand(parsed.data, context);
  },

  async list_annotations(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ListAnnotationsArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const note = await readNoteCommand(parsed.data.noteId);
    if (!note.ok) return note;
    const attachments = await listAttachmentsCommand(note.value.id);
    if (!attachments.ok) return attachments;
    return ok(
      attachments.value.map((attachment) => ({
        attachmentId: attachment.id,
        name: attachment.name,
        url: attachment.url,
        annotations: [...attachment.annotations]
          .sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt))
          .map((annotation) => ({
            page: annotation.page,
            text: annotation.text,
            comment: annotation.comment,
            color: annotation.color,
            // Made in NotaBene, or read from the file — Preview, an iPad.
            origin: annotation.origin,
          })),
      })),
    );
  },

  async read_attachment(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ReadAttachmentArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const attachment = await findAttachment(parsed.data.noteId, parsed.data.attachmentId);
    if (!attachment.ok) return attachment;
    const text = await attachmentTextCommand(attachment.value);
    if (!text.ok) {
      // A scanned PDF has no text until the student runs recognition, which
      // is a choice about their time and their machine the agent cannot make.
      return text.message === 'ocr_required'
        ? fail(
            'not_supported',
            'this document is scanned; the student must import it with text recognition before it can be read',
            text.details,
          )
        : text;
    }
    const body = withoutImportedImages(text.value);
    const { offset, maxChars } = parsed.data;
    const start = Math.min(body.length, pairStart(body, offset));
    const end = pairStart(body, Math.min(body.length, start + maxChars));
    return ok({
      attachmentId: attachment.value.id,
      name: attachment.value.name,
      totalChars: body.length,
      offset,
      text: body.slice(start, end),
      nextOffset: end < body.length ? end : null,
    });
  },

  async list_versions(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ListVersionsArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const note = await readNoteCommand(parsed.data.noteId);
    if (!note.ok) return note;
    const versions = await listSnapshotsCommand(note.value.id);
    if (!versions.ok) return versions;
    return ok({
      noteId: note.value.id,
      currentUpdatedAt: note.value.updatedAt,
      versions: versions.value.slice(0, parsed.data.limit).map((version) => ({
        versionId: version.id,
        title: version.title,
        cause: version.cause,
        savedAt: version.createdAt,
        agentRunId: version.runId,
      })),
      omitted: Math.max(0, versions.value.length - parsed.data.limit),
    });
  },

  async read_version(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = ReadVersionArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const version = await readSnapshotCommand(parsed.data.versionId);
    if (!version.ok) return version;
    // The scope check runs on `noteId`, so a version must belong to it — an
    // id from another note must not read past the check.
    if (version.value.noteId !== parsed.data.noteId) {
      return fail('not_found', `no snapshot ${parsed.data.versionId}`);
    }
    return ok({
      versionId: version.value.id,
      noteId: version.value.noteId,
      title: version.value.title,
      cause: version.value.cause,
      savedAt: version.value.createdAt,
      markdown:
        parsed.data.format === 'markdown' ? docToMarkdown(version.value.doc) : undefined,
      blocks:
        parsed.data.format === 'blocks'
          ? version.value.doc.content.map((node, index) => ({
              index,
              markdown: docToMarkdown({ type: 'doc', content: [node] }).trim(),
            }))
          : undefined,
    });
  },

  async define(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = DefineArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const result = await defineTermCommand(parsed.data, { signal: context.signal });
    if (result.ok) {
      reportModelUsage(context, parsed.data.context, result.value);
    }
    return result;
  },

  async generate_flashcards(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = GenerateFlashcardsArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    // The target is checked before the model is paid for, not after.
    const target = parsed.data.target;
    const checked = await validateVersionedNotes([target], context, 'live');
    if (!checked.ok) return checked;
    const sources = await sourceText(parsed.data.noteIds);
    const deck = await proposeFlashcardsCommand(
      {
        noteIds: parsed.data.noteIds,
        style: parsed.data.style,
        count: parsed.data.count,
      },
      { signal: context.signal },
    );
    if (!deck.ok) return deck;
    reportModelUsage(context, sources, deck.value);
    const saved = await saveFlashcardsToNoteCommand(target.noteId, deck.value, {
      context,
      baseUpdatedAt: target.baseUpdatedAt,
    });
    if (!saved.ok) return saved;
    return ok({
      noteId: saved.value.id,
      title: saved.value.title,
      updatedAt: saved.value.updatedAt,
      deckTitle: deck.value.title,
      cards: deck.value.cards.length,
    });
  },

  async synthesize_notes(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = SynthesizeNotesArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    if (parsed.data.style === 'custom' && !parsed.data.instructions?.trim()) {
      return fail('invalid_input', 'the custom style requires instructions');
    }
    const sources = await sourceText(parsed.data.noteIds);
    const created = await synthesizeNotesCommand(
      parsed.data,
      { signal: context.signal },
      context,
    );
    if (created.ok) reportModelUsage(context, sources, created.value.doc);
    return created;
  },

  async visualize_note(args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const parsed = VisualizeNoteArgs.safeParse(args);
    if (!parsed.success) return invalidArguments(parsed.error.issues);
    const checked = await validateVersionedNotes([parsed.data], context, 'live');
    if (!checked.ok) return checked;
    const sources = await sourceText([parsed.data.noteId]);
    const write = { context, baseUpdatedAt: parsed.data.baseUpdatedAt };

    if (parsed.data.imageAssetId) {
      const note = await readNoteCommand(parsed.data.noteId);
      if (!note.ok) return note;
      const image = inlineImages(note.value.doc).filter(
        (entry) => entry.assetId === parsed.data.imageAssetId,
      )[parsed.data.imageOccurrence];
      if (!image) return fail('not_found', i18n.t('imageDrawing.imageNotFound'));
      const target = { noteId: note.value.id, path: image.path, image: image.image };
      const drawing = await proposeImageDrawingCommand(target, {
        signal: context.signal,
      });
      if (!drawing.ok) return drawing;
      reportModelUsage(context, '', drawing.value.plan);
      context.onModelUsage?.(IMAGE_INPUT_TOKENS);
      const inserted = await insertImageDrawingCommand(
        target,
        drawing.value,
        parsed.data.placement,
        write,
      );
      if (!inserted.ok) return inserted;
      // Carry recognition uncertainties back to the agent alongside the note.
      return ok({ ...inserted.value, imageDrawingWarnings: drawing.value.plan.warnings });
    }

    if (parsed.data.kind === 'mindmap') {
      const map = await proposeMindMapCommand(parsed.data.noteId, {
        signal: context.signal,
      });
      if (!map.ok) return map;
      reportModelUsage(context, sources, {
        map: map.value.map,
        editorial: map.value.editorial,
      });
      return insertMindMapCommand(parsed.data.noteId, map.value, write);
    }
    const diagram = await proposeDiagramCommand(parsed.data.noteId, {
      signal: context.signal,
    });
    if (!diagram.ok) return diagram;
    reportModelUsage(context, sources, {
      answer: diagram.value.answer,
      editorial: diagram.value.editorial,
    });
    return insertDiagramCommand(parsed.data.noteId, diagram.value, write);
  },

  /** Lets an agent act on "the note I'm looking at". */
  async get_app_state(_args: unknown, context: CommandContext) {
    const cancelled = cancelledIfRequested<unknown>(context);
    if (cancelled) return cancelled;
    const editor = useEditorStore.getState();
    const ui = useUiStore.getState();
    // The Tasks view has its own subject. Without it, "break this down into
    // subtasks" arrives with no idea which task "this" is, and the agent has to
    // guess from `list_tasks`.
    const openTask =
      ui.view.kind === 'tasks' && ui.selectedTaskId
        ? (useLibraryStore
            .getState()
            .tasks.find((task) => task.id === ui.selectedTaskId) ?? null)
        : null;
    // With the window closed the server answers for itself, with
    // `windowOpen: false` and nothing open (`closed_window_state` in Rust).
    return ok({
      appVersion: __APP_VERSION__,
      windowOpen: true,
      openNoteId: editor.note?.id ?? null,
      openNoteTitle: editor.note?.title ?? null,
      saveState: editor.saveState,
      view: ui.view,
      selection: ui.multiSelection,
      openTaskId: openTask?.id ?? null,
      openTaskTitle: openTask?.title ?? null,
      // Only the closed window has something to explain.
      notice: null,
    });
  },
};

/** An attachment, looked up through the note that owns it — which is what
 * the scope check sees, so the two cannot disagree. */
async function findAttachment(
  noteId: string,
  attachmentId: string,
): Promise<CommandResult<Attachment>> {
  const note = await readNoteCommand(noteId);
  if (!note.ok) return note;
  const attachments = await listAttachmentsCommand(note.value.id);
  if (!attachments.ok) return attachments;
  const attachment = attachments.value.find((entry) => entry.id === attachmentId);
  return attachment
    ? ok(attachment)
    : fail('not_found', `no attachment ${attachmentId} on this note`);
}

/** Imported images arrive as `nb-import-asset:` placeholders that mean
 * nothing outside an import; to a reader they are noise. */
/**
 * `at`, or one before it when it falls between the halves of a surrogate
 * pair, so a page never carries half a character and the next page starts on
 * it. The native read pages the same way.
 */
function pairStart(text: string, at: number): number {
  const low = text.charCodeAt(at);
  const high = text.charCodeAt(at - 1);
  return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? at - 1 : at;
}

function withoutImportedImages(markdown: string): string {
  return markdown.replaceAll(/!\[[^\]]*\]\(nb-import-asset:[^)]*\)\n?/g, '');
}

/** The source text a study feature is about to send, for charging its cost. */
async function sourceText(noteIds: string[]): Promise<string> {
  const parts: string[] = [];
  for (const noteId of noteIds) {
    const note = await readNoteCommand(noteId);
    if (note.ok) parts.push(note.value.plainText);
  }
  return parts.join('\n');
}

/** An estimate, like every token count the agent keeps: what went to the
 * model plus what came back. */
function reportModelUsage(context: CommandContext, input: string, output: unknown): void {
  context.onModelUsage?.(estimateTokens(input) + estimateTokens(JSON.stringify(output)));
}

/** Read a task back so a trash or restore answers with the row it moved. */
async function readTask(taskId: string): Promise<CommandResult<Task>> {
  const tasks = await listTasksCommand({ scope: 'all', limit: 500 });
  if (!tasks.ok) return tasks;
  const task = tasks.value.find((entry) => entry.id === taskId);
  return task ? ok(task) : fail('not_found', `no task ${taskId}`);
}

/**
 * `update_note`'s body edit without resending the body: Markdown before, the
 * patched blocks, Markdown after. `notabene_core::note::blocks` is the native
 * copy, held to this one by `fixtures/block-patches.json`.
 */
export function applyDeltaContent(
  original: Note['doc']['content'],
  edit: {
    prependMarkdown?: string;
    appendMarkdown?: string;
    patches?: z.infer<typeof NoteBlockPatchArgs>[];
  },
): CommandResult<Note['doc']['content']> {
  const prefix = edit.prependMarkdown ? markdownToDoc(edit.prependMarkdown).content : [];
  const suffix = edit.appendMarkdown ? markdownToDoc(edit.appendMarkdown).content : [];
  const patched = edit.patches
    ? applyNoteBlockPatches(original, edit.patches)
    : ok(original);
  if (!patched.ok) return patched;
  return ok([...prefix, ...patched.value, ...suffix]);
}

function applyNoteBlockPatches(
  original: Note['doc']['content'],
  patches: z.infer<typeof NoteBlockPatchArgs>[],
): CommandResult<Note['doc']['content']> {
  const grouped = new Map<number, typeof patches>();
  for (const patch of patches) {
    if (patch.index > original.length) {
      return fail(
        'invalid_input',
        `block patch index ${patch.index} is outside the note`,
      );
    }
    const atIndex = grouped.get(patch.index) ?? [];
    if (patch.action !== 'insert' && atIndex.some((entry) => entry.action !== 'insert')) {
      return fail(
        'invalid_input',
        `block ${patch.index} has more than one replacement or removal`,
      );
    }
    atIndex.push(patch);
    grouped.set(patch.index, atIndex);
  }

  const content: Note['doc']['content'] = [];
  for (let index = 0; index <= original.length; index += 1) {
    const atIndex = grouped.get(index) ?? [];
    for (const patch of atIndex.filter((entry) => entry.action === 'insert')) {
      content.push(...markdownToDoc(patch.markdown ?? '').content);
    }
    if (index === original.length) break;
    const mutation = atIndex.find((entry) => entry.action !== 'insert');
    if (!mutation) content.push(original[index]!);
    else if (mutation.action === 'replace') {
      content.push(...markdownToDoc(mutation.markdown ?? '').content);
    }
  }
  return ok(content);
}

function joinTaskDetails(
  before: string | undefined,
  current: string,
  after: string | undefined,
): string {
  return [before, current, after]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join('\n\n');
}

async function validateVersionedNotes(
  requested: { noteId: string; baseUpdatedAt: string }[],
  context: CommandContext,
  expectedState: 'live' | 'trashed',
): Promise<CommandResult<Note[]>> {
  if (new Set(requested.map((note) => note.noteId)).size !== requested.length) {
    return fail('invalid_input', 'each note may appear only once');
  }
  const notes: Note[] = [];
  for (const request of requested) {
    const cancelled = cancelledIfRequested<Note[]>(context);
    if (cancelled) return cancelled;
    const result = await readNoteCommand(request.noteId);
    if (!result.ok) return result;
    if (result.value.updatedAt !== request.baseUpdatedAt) {
      return fail('conflict', 'the note changed after it was read', {
        noteId: result.value.id,
        expectedUpdatedAt: request.baseUpdatedAt,
        actualUpdatedAt: result.value.updatedAt,
      });
    }
    const isTrashed = result.value.trashedAt !== null;
    if (expectedState === 'live' ? isTrashed : !isTrashed) {
      return fail(
        'invalid_input',
        expectedState === 'live'
          ? 'a note is already in Trash'
          : 'a note is not in Trash',
        { noteId: result.value.id },
      );
    }
    notes.push(result.value);
  }
  return ok(notes);
}

/** One invocation door for the MCP bridge and the in-app loop. */
export function executeToolHandler(
  method: AgentToolName,
  args: unknown,
  context: CommandContext,
): Promise<CommandResult<unknown>> {
  // Before any schema sees it: see `bounds.ts` for what a schema does with it.
  const excess = overBounds(args, TOOL_CALL_BOUNDS);
  if (excess) {
    return Promise.resolve(
      fail('invalid_input', `the arguments are too large: ${excess}`),
    );
  }
  return TOOL_HANDLERS[method](args, context);
}

export type ToolMethod = AgentToolName;
