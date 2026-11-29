/**
 * Agent skills (plan §5 item 6): a picked skill becomes an ordinary run with a
 * fixed plan, and no planning call is made for it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { AGENT_TOOL_GUIDE } from '@/lib/ai/agent';
import { AGENT_SKILL_IDS, skillInstruction, skillMissing } from '@/lib/ai/agentSkills';
import { useAgentStore } from '@/lib/state/agentStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { localDay } from '@/lib/utils/calendar';
import { planAgentSkillCommand } from './agentCommands';
import { createNoteCommand } from './noteCommands';
import { createCourseCommand } from './organizationCommands';

const planner = vi.hoisted(() => ({ requestAgentPlan: vi.fn() }));

vi.mock('@/lib/ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai')>()),
  ...planner,
}));

vi.mock('./aiCommands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./aiCommands')>();
  const { providerById } = await import('@/lib/ai');
  return {
    ...actual,
    providerFor: async () => ({
      ok: true,
      provider: {
        definition: providerById('anthropic')!,
        baseUrl: 'http://model.test',
        apiKey: 'k',
        model: 'test-model',
      },
    }),
  };
});

const day = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return localDay(date);
};

beforeEach(() => {
  memoryLibraryAdapter.reset();
  localStorage.clear();
  useAgentStore.setState({ runs: [], activeRunId: null });
  planner.requestAgentPlan.mockReset();
});

async function course(name = 'Microeconomics') {
  const created = await createCourseCommand({ name });
  if (!created.ok) throw new Error(created.message);
  return created.value;
}

describe('agent skills', () => {
  it('starts After the lecture on the open note, with its plan and no planning call', async () => {
    const note = await createNoteCommand({ title: 'Lecture 5 — Elasticity' });
    if (!note.ok) throw new Error(note.message);

    const result = await planAgentSkillCommand({
      skill: 'afterLecture',
      noteId: note.value.id,
    });
    if (!result.ok) throw new Error(result.message);
    expect(planner.requestAgentPlan).not.toHaveBeenCalled();
    expect(result.value).toMatchObject({
      skill: 'afterLecture',
      status: 'planned',
      reviewed: false,
      scope: { kind: 'selection', noteIds: [note.value.id] },
    });
    expect(result.value.plan.steps.map((step) => step.expectedTools)).toEqual([
      ['read_note'],
      ['list_courses', 'list_tags', 'organize', 'manage_tags'],
      ['create_task'],
    ]);
    expect(result.value.plan.summary).toContain('Lecture 5 — Elasticity');
    expect(result.value.instruction).toContain(note.value.id);
    expect(useAgentStore.getState().activeRunId).toBe(result.value.id);
  });

  it('holds Tidy a course for review, because it may merge', async () => {
    const economics = await course();
    const result = await planAgentSkillCommand({
      skill: 'tidyCourse',
      courseId: economics.id,
    });
    expect(result).toMatchObject({
      ok: true,
      value: { reviewed: true, scope: { kind: 'course', courseId: economics.id } },
    });
  });

  it('holds every skill for review when the student asked to see every plan', async () => {
    const economics = await course();
    useSettingsStore.setState((state) => ({
      settings: { ...state.settings, agentReview: 'always' },
    }));
    try {
      const result = await planAgentSkillCommand({
        skill: 'prepareExam',
        courseId: economics.id,
        examDate: day(14),
      });
      expect(result).toMatchObject({ ok: true, value: { reviewed: true } });
    } finally {
      useSettingsStore.setState((state) => ({
        settings: { ...state.settings, agentReview: 'large' },
      }));
    }
  });

  it('refuses an exam with no date, or one that has passed, before anything is made', async () => {
    const economics = await course();
    expect(
      await planAgentSkillCommand({ skill: 'prepareExam', courseId: economics.id }),
    ).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(
      await planAgentSkillCommand({
        skill: 'prepareExam',
        courseId: economics.id,
        examDate: day(0),
      }),
    ).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(useAgentStore.getState().runs).toHaveLength(0);
  });

  it('refuses a course or a note that does not exist', async () => {
    expect(
      await planAgentSkillCommand({ skill: 'tidyCourse', courseId: 'nope' }),
    ).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    expect(
      await planAgentSkillCommand({ skill: 'afterLecture', noteId: 'nope' }),
    ).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    expect(await planAgentSkillCommand({ skill: 'afterLecture' })).toMatchObject({
      ok: false,
      code: 'invalid_input',
    });
  });

  it('sends a procedure only when picked: nothing of the skills is in the standing prompt', () => {
    const today = day(0);
    for (const id of AGENT_SKILL_IDS) {
      const procedure = skillInstruction(id, {
        note: { id: 'n', title: 'T' },
        course: { id: 'c', name: 'C' },
        examDate: day(10),
        today,
      });
      expect(AGENT_TOOL_GUIDE).not.toContain(procedure.split('\n')[0]!);
    }
    expect(AGENT_TOOL_GUIDE).not.toMatch(/Skill "/);
    expect(skillMissing('afterLecture', { today })).toBe('note');
  });
});
