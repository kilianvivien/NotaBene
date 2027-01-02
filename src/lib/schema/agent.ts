import { WebEvidenceSchema } from './webSearch';
import { z } from 'zod';
import { CourseSchema, SectionSchema, TagSchema, TaskSchema } from './schema';

/** Exactly the MCP surface. The in-app agent imports this list rather than
 * growing a private capability that external agents do not have. */
export const AGENT_TOOL_NAMES = [
  'get_app_state',
  'list_courses',
  'list_tags',
  'list_notes',
  'search_notes',
  'read_note',
  'create_note',
  'update_note',
  'merge_notes',
  'trash_notes',
  'restore_notes',
  'archive_notes',
  'manage_tags',
  'create_course',
  'export_notes',
  'organize',
  'list_tasks',
  'create_task',
  'update_task',
  'complete_task',
  'link_task_note',
  // Tier 2 (plan §3.2): what a researcher works from, and NotaBene's own
  // study features. Reads first, then the three that write.
  'list_annotations',
  'read_attachment',
  'list_versions',
  'read_version',
  'define',
  'generate_flashcards',
  'synthesize_notes',
  'visualize_note',
  // The graph's unlinked mentions (plan §5): find them, then link them.
  'find_mentions',
  'link_mentions',
  // Plan §5 item 1: what relates to a note, each row with its reason.
  'find_related',
  // Plan §4 item 4 over MCP: the lecture review, propose-only. It spends the
  // student's key and writes nothing; applying stays the student's.
  'review_lecture',
] as const;
export const AgentToolNameSchema = z.enum(AGENT_TOOL_NAMES);
export type AgentToolName = z.infer<typeof AgentToolNameSchema>;

const AgentPlanStepSchema = z.object({
  description: z.string().trim().min(1).max(500),
  expectedTools: z.array(AgentToolNameSchema).max(AGENT_TOOL_NAMES.length),
  /** Machine references stay separate from the sentence shown to the student. */
  noteIds: z.array(z.string().min(1)).max(500).default([]),
});

/** Shape requested from the model. Titles are resolved from the library after
 * parsing rather than trusted to a generated plan. */
const AgentPlanDraftBaseSchema = z.object({
  summary: z.string().trim().min(1).max(1_000),
  steps: z.array(AgentPlanStepSchema).min(1).max(16),
  /** The planner's own reading of the task's size. One input to whether the
   * student reviews the plan first (`planNeedsReview`), never the only one. */
  complexity: z.enum(['simple', 'complex']).optional(),
});
const executablePlan = (plan: z.infer<typeof AgentPlanDraftBaseSchema>) =>
  plan.steps.some((step) => step.expectedTools.length > 0);
export const AgentPlanDraftSchema = AgentPlanDraftBaseSchema.refine(executablePlan, {
  message: 'an executable plan must name at least one expected tool',
});
export type AgentPlanDraft = z.infer<typeof AgentPlanDraftSchema>;

export const AgentPlanSchema = AgentPlanDraftBaseSchema.extend({
  /** Trusted id/title pairs captured when the plan was made. The UI resolves
   * `noteIds` through this table and never prints an internal id. */
  noteReferences: z
    .array(
      z.object({
        noteId: z.string().min(1),
        title: z.string(),
      }),
    )
    .max(500)
    .default([]),
});
export type AgentPlan = z.infer<typeof AgentPlanSchema>;

const AgentToolCallSchema = z.object({
  tool: AgentToolNameSchema,
  arguments: z.record(z.string(), z.unknown()).default({}),
  rationale: z.string().trim().min(1).max(1_000),
});

/** Most a run may ask the student (plan §3.2, item 3) — enough to resolve an
 * ambiguity, too few to turn a run into a chat. */
export const MAX_AGENT_QUESTIONS = 2;

export const AgentQuestionSchema = z.object({
  question: z.string().trim().min(1).max(500),
  /** Offered as cards; the student may also type an answer of their own. */
  options: z.array(z.string().trim().min(1).max(200)).max(4).default([]),
});
export type AgentQuestion = z.infer<typeof AgentQuestionSchema>;

export const AgentDecisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('tool'), ...AgentToolCallSchema.shape }),
  /** Several calls in one turn, from native function calling. Only reads run
   * in parallel; the loop executes anything else in order. */
  z.object({
    action: z.literal('batch'),
    calls: z.array(AgentToolCallSchema).min(1).max(8),
  }),
  z.object({ action: z.literal('ask'), ...AgentQuestionSchema.shape }),
  z.object({
    action: z.literal('done'),
    /** Explicit self-check against the original instruction. The command layer
     * also verifies that every operation promised by the plan succeeded. */
    outcomeAchieved: z.boolean(),
    summary: z.string().trim().min(1).max(2_000),
    /** Planned changes the model found unnecessary — already in place, or
     * nothing matched — with the reason in `summary`. The completion audit
     * stops owing them. Unknown names are ignored, not refused. */
    notNeeded: z.array(z.string().max(100)).max(40).optional(),
  }),
]);
export type AgentDecision = z.infer<typeof AgentDecisionSchema>;

/**
 * Where a long run stands, written by the model when its record of calls
 * nears the input limit (plan §3.2 item 9). The loop continues from this in
 * place of the calls it condensed, so it must carry everything the rest of the
 * run needs: what is finished, what is left, and the facts — ids and versions
 * included — that later steps depend on.
 */
export const AgentProgressSchema = z.object({
  done: z.array(z.string().trim().min(1).max(500)).max(60),
  remaining: z.array(z.string().trim().min(1).max(500)).max(30),
  findings: z.array(z.string().trim().min(1).max(1_000)).max(60).default([]),
  notesTouched: z
    .array(
      z.object({
        noteId: z.string().min(1),
        title: z.string().max(500).default(''),
        updatedAt: z.string().optional(),
      }),
    )
    .max(200)
    .default([]),
});
export type AgentProgress = z.infer<typeof AgentProgressSchema>;

export const AgentScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('selection'), noteIds: z.array(z.string().min(1)).min(1) }),
  z.object({ kind: z.literal('course'), courseId: z.string().min(1) }),
  z.object({ kind: z.literal('library') }),
]);
export type AgentScope = z.infer<typeof AgentScopeSchema>;

export const AgentBudgetSchema = z.object({
  tokenCeiling: z.number().int().positive(),
  toolCallCeiling: z.number().int().positive(),
  wallClockMs: z.number().int().positive(),
});
export type AgentBudget = z.infer<typeof AgentBudgetSchema>;

export const AgentToolCallRecordSchema = z.object({
  id: z.string().min(1),
  tool: AgentToolNameSchema,
  arguments: z.record(z.string(), z.unknown()),
  rationale: z.string(),
  status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
  resultPreview: z.string().optional(),
  error: z.string().optional(),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().optional(),
});
export type AgentToolCallRecord = z.infer<typeof AgentToolCallRecordSchema>;

export const AgentTouchedNoteSchema = z.object({
  /** Last revision written by this run, for snapshot fallback after restart. */
  updatedAt: z.string().optional(),
  noteId: z.string().min(1),
  title: z.string(),
  snapshotId: z.string().nullable(),
  created: z.boolean(),
});
export type AgentTouchedNote = z.infer<typeof AgentTouchedNoteSchema>;

export const AgentUndoJournalSchema = z.object({
  notesBefore: z.array(
    z.object({
      noteId: z.string().min(1),
      courseId: z.string().nullable(),
      sectionId: z.string().nullable(),
      tagIds: z.array(z.string()),
      pinned: z.boolean(),
      archived: z.boolean(),
      /** Optional so journals written before recoverable Trash tools remain valid. */
      trashedAt: z.string().datetime().nullable().optional(),
    }),
  ),
  createdNoteIds: z.array(z.string()),
  createdCourses: z.array(CourseSchema),
  createdSections: z.array(SectionSchema),
  createdTagIds: z.array(z.string()),
  tagsBeforeRename: z.array(TagSchema),
  /** Optional throughout, so journals written before tasks existed stay valid. */
  tasksBefore: z.array(TaskSchema).optional(),
  createdTaskIds: z.array(z.string()).optional(),
  /** The full link set for every task a run touched, as it stood before. */
  taskLinksBefore: z
    .array(z.object({ taskId: z.string().min(1), noteIds: z.array(z.string()) }))
    .optional(),
  /** The same rows as the run left them, so undo can tell that something moved
   * on since. Runs from before 2.1 have none and are undone without the check. */
  tagsAfterRename: z.array(TagSchema).optional(),
  tasksAfter: z.array(TaskSchema).optional(),
  taskLinksAfter: z
    .array(z.object({ taskId: z.string().min(1), noteIds: z.array(z.string()) }))
    .optional(),
});
export type AgentUndoJournal = z.infer<typeof AgentUndoJournalSchema>;

/** Something a run's undo left as it is, and why. */
export const AgentKeptSchema = z.object({
  kind: z.enum(['note', 'task', 'tag', 'section', 'course']),
  id: z.string().min(1),
  name: z.string(),
  why: z.enum(['changed', 'gone', 'inUse', 'nameTaken']),
});
export type AgentKept = z.infer<typeof AgentKeptSchema>;

const Count = z.number().int().nonnegative();

/** What a run's undo did, in numbers. */
export const AgentRestoredSchema = z.object({
  notes: Count,
  tasks: Count,
  tags: Count,
  archivedNotes: Count,
  trashedTasks: Count,
  deletedTags: Count,
  deletedSections: Count,
  deletedCourses: Count,
});
export type AgentRestored = z.infer<typeof AgentRestoredSchema>;

/**
 * Metadata writes a run recorded instead of making (plan §3.2 item 8), shown
 * to the student as one changeset with Apply and Cancel. Lives in the run
 * journal, not the library: nothing here exists until it is applied.
 */
export const AgentChangesetSchema = z.object({
  /** `staging` while the run records; then `pending` until the student
   * decides, unless it was small enough to apply on its own. */
  state: z.enum(['staging', 'pending', 'applied', 'discarded']),
  calls: z
    .array(
      z.object({
        id: z.string().min(1),
        tool: AgentToolNameSchema,
        arguments: z.record(z.string(), z.unknown()),
      }),
    )
    .max(500),
  /** The `updatedAt` each note had after the run's own last write to it. At
   * apply time a note may have moved on from the version a staged call read
   * only by the run's own hand; anything else is somebody else's edit. */
  noteVersions: z.record(z.string(), z.string()).default({}),
  /** Notes left out when applying because they changed outside the run. */
  skipped: z
    .array(z.object({ noteId: z.string().min(1), title: z.string() }))
    .max(500)
    .optional(),
});
export type AgentChangeset = z.infer<typeof AgentChangesetSchema>;

export const AgentRunRecordSchema = z.object({
  web: WebEvidenceSchema.optional(),
  id: z.string().min(1),
  /** Follow-ups are separate undo units, but remain linked to the run whose
   * result the student is refining. Optional keeps existing v1 journals valid. */
  parentRunId: z.string().min(1).optional(),
  instruction: z.string().min(1),
  scope: AgentScopeSchema,
  plan: AgentPlanSchema,
  budget: AgentBudgetSchema,
  status: z.enum(['planned', 'running', 'completed', 'failed', 'cancelled', 'undone']),
  calls: z.array(AgentToolCallRecordSchema),
  touchedNotes: z.array(AgentTouchedNoteSchema),
  undoJournal: AgentUndoJournalSchema,
  /** Set by the undo, when it could not put everything back. */
  undoKept: z.array(AgentKeptSchema).optional(),
  /** Absent on runs undone before 2.1. */
  undoRestored: AgentRestoredSchema.optional(),
  tokensUsed: z.number().int().nonnegative(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  summary: z.string().optional(),
  error: z.string().optional(),
  /** The student's standing instructions as they stood when the plan was
   * made, so the run follows what the review gate showed. */
  standingInstructions: z.string().max(4_000).optional(),
  /** Whether the student saw the plan before it ran. Absent on runs from
   * before review became conditional, which were all reviewed. */
  reviewed: z.boolean().optional(),
  /** Why a run ended short of its verdict, when it was a ceiling. Offered
   * back as *Keep going*. */
  stoppedAt: z.enum(['tokens', 'tools', 'time']).optional(),
  /** How the run spoke to its model: native function calls or the JSON
   * decision document. Recorded for the evaluation corpus. */
  toolMode: z.enum(['native', 'json']).optional(),
  /** A question waiting for the student. The run is suspended until answered. */
  pendingQuestion: AgentQuestionSchema.extend({ id: z.string().min(1) }).optional(),
  questions: z
    .array(AgentQuestionSchema.extend({ answer: z.string().max(2_000).nullable() }))
    .max(MAX_AGENT_QUESTIONS)
    .optional(),
  changeset: AgentChangesetSchema.optional(),
  /** The built-in skill the run was started from (plan §5 item 6), whose
   * procedure is `instruction`. The panel shows the skill's name instead. */
  skill: z.enum(['afterLecture', 'prepareExam', 'tidyCourse']).optional(),
});
export type AgentRunRecord = z.infer<typeof AgentRunRecordSchema>;

export const PersistedAgentRunsSchema = z.object({
  version: z.literal(1),
  runs: z.array(AgentRunRecordSchema).max(20),
});
