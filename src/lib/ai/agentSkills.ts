import { agentSkill, agentSkillSteps } from '@/lib/core';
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
import {
  AgentToolNameSchema,
  type AgentPlanDraft,
  type AgentScope,
  type AgentToolName,
} from '@/lib/schema';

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

/** The reads every run of a skill starts with. The run makes them itself, so
 * the model's first turn already has what it decides from. */
export function skillOpening(
  id: AgentSkillId,
  scope: AgentScope,
  t: Translate,
): { tool: AgentToolName; arguments: Record<string, unknown>; rationale: string }[] {
  const step = (key: string) => t(`agent.skills.${id}.steps.${key}`);
  if (id === 'afterLecture') {
    const noteId = scope.kind === 'selection' ? scope.noteIds[0] : undefined;
    const args = { noteId, format: 'markdown' };
    return noteId
      ? [{ tool: 'read_note', arguments: args, rationale: step('read') }]
      : [];
  }
  const list = (key: string) => ({
    tool: 'list_notes' as const,
    arguments: { limit: 200 },
    rationale: step(key),
  });
  if (id === 'prepareExam') return [list('gather')];
  return [
    list('survey'),
    { tool: 'find_mentions', arguments: {}, rationale: step('link') },
  ];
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
  const prefix = `agent.skills.${id}`;
  const date = context.examDate ? (context.examLabel ?? context.examDate) : null;
  const noDate = id === 'prepareExam' && !date;
  const values =
    id === 'afterLecture'
      ? { title: context.note!.title }
      : { course: context.course!.name, ...(date ? { date } : {}) };
  return {
    summary: t(`${prefix}.${noDate ? 'summaryNoDate' : 'summary'}`, values),
    complexity: id === 'tidyCourse' ? 'complex' : 'simple',
    steps: agentSkillSteps(id).map(([key, tools]) => ({
      description:
        key === 'plan'
          ? noDate
            ? t(`${prefix}.steps.planNoDate`)
            : t(`${prefix}.steps.plan`, { date })
          : t(`${prefix}.steps.${key}`),
      expectedTools: tools.map((tool) => AgentToolNameSchema.parse(tool)),
      noteIds: id === 'afterLecture' ? [context.note!.id] : [],
    })),
  };
}

/**
 * The procedure the model follows. Short on purpose: the plan already names
 * the tools, and the tool definitions say how to call them.
 */
export function skillInstruction(id: AgentSkillId, context: SkillContext): string {
  return agentSkill(id, context);
}

/** A `YYYY-MM-DD` day as the student reads it, in their language. */
export function examDayLabel(day: string, locale: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year!, month! - 1, date!).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
  });
}
