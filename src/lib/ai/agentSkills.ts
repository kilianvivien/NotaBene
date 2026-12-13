/**
 * Agent skills (plan §5 item 6): three built-in procedures the student picks
 * in the agent panel. Pure — `planAgentSkillCommand` turns one into a run.
 *
 * - A skill is sent **only when it is picked**. Nothing here is in the system
 *   prompt or any tool definition, so an ordinary run pays no tokens for it.
 * - It brings its own plan, so no planning call is made. `planNeedsReview`
 *   still decides whether the student sees the plan first: *Tidy a course*
 *   promises `merge_notes`, so it always waits.
 * - It widens nothing: the scope is the note or the course the student chose,
 *   and the tools, staging, ceilings and undo are a typed run's.
 *
 * The procedure is in English, like the rest of the agent's prompts; the plan
 * the student reads is translated, and the run answers in their language.
 */
import type { AgentPlanDraft, AgentScope, AgentToolName } from '@/lib/schema';

export const AGENT_SKILL_IDS = ['afterLecture', 'prepareExam', 'tidyCourse'] as const;
export type AgentSkillId = (typeof AGENT_SKILL_IDS)[number];

/** What a skill needs before it can start, and what the panel asks for. */
export const SKILL_NEEDS: Record<
  AgentSkillId,
  readonly ('note' | 'course' | 'examDate')[]
> = {
  afterLecture: ['note'],
  prepareExam: ['course', 'examDate'],
  tidyCourse: ['course'],
};

export interface SkillContext {
  /** The lecture note, for *After the lecture*. */
  note?: { id: string; title: string };
  course?: { id: string; name: string };
  /** `YYYY-MM-DD`, in the student's own calendar. */
  examDate?: string;
  /** The same day as the student reads it ("15 December"), for the plan. */
  examLabel?: string;
  /** `YYYY-MM-DD`: the study plan starts tomorrow. */
  today: string;
}

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** What is missing before `id` can start, or `null` when it can. */
export function skillMissing(
  id: AgentSkillId,
  context: SkillContext,
): 'note' | 'course' | 'examDate' | 'examPast' | null {
  for (const need of SKILL_NEEDS[id]) {
    if (need === 'note' && !context.note) return 'note';
    if (need === 'course' && !context.course) return 'course';
    if (need === 'examDate') {
      if (!context.examDate || !/^\d{4}-\d{2}-\d{2}$/.test(context.examDate))
        return 'examDate';
      if (context.examDate <= context.today) return 'examPast';
    }
  }
  return null;
}

export function skillScope(id: AgentSkillId, context: SkillContext): AgentScope {
  if (id === 'afterLecture') return { kind: 'selection', noteIds: [context.note!.id] };
  return { kind: 'course', courseId: context.course!.id };
}

const step = (
  description: string,
  expectedTools: AgentToolName[],
  noteIds: string[] = [],
) => ({
  description,
  expectedTools,
  noteIds,
});

/**
 * The plan the student reviews or watches. Every tool a step names is one the
 * completion audit expects to succeed, so a step only names what the skill
 * always needs; where the library may already be in order (nothing to file,
 * nothing duplicated) the run says so in `finish.notNeeded`, as any run may.
 */
export function skillPlan(
  id: AgentSkillId,
  context: SkillContext,
  t: Translate,
): AgentPlanDraft {
  const prefix = `agent.skills.${id}.steps`;
  if (id === 'afterLecture') {
    const noteIds = [context.note!.id];
    return {
      summary: t(`agent.skills.${id}.summary`, { title: context.note!.title }),
      complexity: 'simple',
      steps: [
        step(t(`${prefix}.read`), ['read_note'], noteIds),
        step(
          t(`${prefix}.file`),
          ['list_courses', 'list_tags', 'organize', 'manage_tags'],
          noteIds,
        ),
        step(t(`${prefix}.tasks`), ['create_task'], noteIds),
      ],
    };
  }
  if (id === 'prepareExam') {
    // Before a date is picked the setup still shows the plan, in words written
    // for no date — not a date-shaped sentence with "the exam" in the hole.
    const date = context.examDate ? (context.examLabel ?? context.examDate) : null;
    return {
      summary: date
        ? t(`agent.skills.${id}.summary`, { course: context.course!.name, date })
        : t(`agent.skills.${id}.summaryNoDate`, { course: context.course!.name }),
      complexity: 'simple',
      steps: [
        step(t(`${prefix}.gather`), ['list_notes']),
        step(t(`${prefix}.sheet`), ['synthesize_notes']),
        step(t(`${prefix}.cards`), ['generate_flashcards']),
        step(date ? t(`${prefix}.plan`, { date }) : t(`${prefix}.planNoDate`), [
          'create_task',
        ]),
      ],
    };
  }
  return {
    summary: t(`agent.skills.${id}.summary`, { course: context.course!.name }),
    complexity: 'complex',
    steps: [
      step(t(`${prefix}.survey`), ['list_courses', 'list_notes']),
      step(t(`${prefix}.file`), ['organize', 'manage_tags']),
      step(t(`${prefix}.merge`), ['merge_notes']),
      step(t(`${prefix}.link`), ['find_mentions', 'link_mentions']),
    ],
  };
}

/**
 * The procedure the model follows. Short on purpose: the plan already names
 * the tools, and the tool definitions say how to call them.
 */
export function skillInstruction(id: AgentSkillId, context: SkillContext): string {
  if (id === 'afterLecture') {
    const title = context.note!.title;
    return [
      `Skill "After the lecture", on the lecture note "${title}" (noteId ${context.note!.id}) only.`,
      '1. Read the note as Markdown.',
      '2. File it: if it has no course, or no section while its course has sections, move it with organize to the course and section its subject belongs to. Leave a note that is already filed sensibly where it is. Tag it with existing tags that clearly fit (list_tags first); do not invent a taxonomy.',
      '3. For every deadline, reading, exercise or exam the note says was announced, create one task linked to the note (noteIds), with dueAt when the note gives a date. Create nothing the note does not announce.',
      'Never rewrite the note. Whatever needed no change — already filed, nothing announced — goes in notNeeded, and the summary says so.',
    ].join('\n');
  }
  if (id === 'prepareExam') {
    const course = context.course!.name;
    return [
      `Skill "Prepare an exam": the exam for the course "${course}" is on ${context.examDate}; today is ${context.today}.`,
      "1. List the course's notes. Leave out transcripts and notes tagged type:summary. Use the list to select IDs. Both study tools read the notes themselves, so read_note is only needed for ambiguous entries.",
      `2. synthesize_notes with style "revision" from the notes that carry the course's content, titled "Revision sheet — ${course}".`,
      "3. generate_flashcards from the same notes, into the revision sheet (its noteId and updatedAt from step 2's result).",
      `4. A study plan as tasks: one task per topic or group of notes, dated between tomorrow and the day before ${context.examDate}, each linked to the notes it covers; then one task for the exam itself on ${context.examDate}.`,
      'Change no existing note.',
    ].join('\n');
  }
  const course = context.course!.name;
  return [
    `Skill "Tidy a course", on the course "${course}" only.`,
    "1. Read the course's sections and list its notes.",
    '2. Move notes with no section into the section they belong to; create a section only when several notes share a subject no section covers. Use one createSection object per organize call with all its moves. Tag notes with existing tags that clearly fit.',
    '3. Merge only true duplicates — the same subject with overlapping text; read both to be sure — keeping the sources archived (sourceFate "archive").',
    "4. Find the course's unlinked mentions and link them all in one call.",
    'Never move a note out of the course. Steps with nothing to do go in notNeeded.',
  ].join('\n');
}

/** A `YYYY-MM-DD` day as the student reads it, in their language. */
export function examDayLabel(day: string, locale: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year!, month! - 1, date!).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
  });
}
