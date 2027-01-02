import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiTransport, library, secrets } from '@/lib/adapters';
import { planAgentSkillCommand, runAgentCommand } from '@/lib/commands/agentCommands';
import { agentToolParameters } from '@/lib/mcp/toolHandlers';
import { AGENT_TOOL_NAMES, type AgentPlan, type AgentToolName } from '@/lib/schema';
import { useAgentStore } from '@/lib/state/agentStore';
import { agentToolDefinitions, definitionsFor, guideFor } from './agent';
import { AGENT_PLAN_GUIDE, bringIn, toolkitFor } from './agentToolkit';
import {
  configureAgentProvider,
  runAgentCase,
  seedEvaluationLibrary,
  selectAgentCases,
} from './agentEvaluationRunner';
import { secretKeyFor } from './providers';

const plan = (...tools: AgentToolName[]): AgentPlan => ({
  summary: 'Do it.',
  noteReferences: [],
  steps: [{ description: 'Do it.', expectedTools: tools, noteIds: [] }],
});
const everywhere = { kind: 'library' } as const;
const all = agentToolDefinitions(agentToolParameters());

describe('the tools a run is shown', () => {
  it('are the planned ones, what goes with them, and the rest by name', () => {
    const toolkit = toolkitFor(plan('link_mentions'), everywhere)!;
    expect([...toolkit.offered].sort()).toEqual([
      'find_mentions',
      'link_mentions',
      'list_notes',
      'read_note',
      'search_notes',
    ]);
    expect(toolkit.offered.size + toolkit.others.size).toBe(AGENT_TOOL_NAMES.length);

    const shown = definitionsFor({ toolDefinitions: all, toolkit });
    expect(shown.map(({ name }) => name).slice(-3)).toEqual([
      'finish',
      'ask_student',
      'more_tools',
    ]);
    // `finish` can only call off a change the run could make.
    const finish = shown.find(({ name }) => name === 'finish')!;
    expect(JSON.stringify(finish)).toContain('"enum":["link_mentions"]');
    expect(JSON.stringify(shown).length).toBeLessThan(JSON.stringify(all).length / 3);
    expect(guideFor(toolkit)).toMatch(/^- link_mentions \{/m);
    expect(guideFor(toolkit)).not.toMatch(/^- trash_notes \{/m);
  });

  it('are all of them for a follow-up, whose plan names none', () => {
    expect(toolkitFor(plan(), everywhere)).toBeUndefined();
    expect(definitionsFor({ toolDefinitions: all })).toBe(all);
  });

  it('never name one that the run may not use', () => {
    const course = toolkitFor(plan('organize'), { kind: 'course', courseId: 'c' })!;
    expect(course.others.has('create_course')).toBe(false);
    const web = toolkitFor(plan('create_note'), everywhere, (tool) =>
      ['create_note', 'read_note', 'list_notes', 'search_notes'].includes(tool),
    )!;
    expect([...web.offered]).not.toContain('update_note');
    expect(web.others.size).toBe(0);
  });

  it('grow only by a real tool that was waiting', () => {
    const toolkit = toolkitFor(plan('organize'), everywhere)!;
    expect(bringIn(toolkit, ['empty_trash', 'organize'])).toBe(false);
    expect(bringIn(toolkit, ['manage_tags'])).toBe(true);
    expect(toolkit.offered.has('manage_tags')).toBe(true);
  });

  it('are all described to the planner', () => {
    for (const name of AGENT_TOOL_NAMES)
      expect(AGENT_PLAN_GUIDE).toMatch(new RegExp(`^- ${name} — \\w`, 'm'));
  });
});

describe('a run with fewer tools', () => {
  const sent: string[] = [];
  /** Answers each request in turn; a list is tool calls, an object a document. */
  function play(provider: 'anthropic' | 'openai', turns: (() => unknown)[]) {
    sent.length = 0;
    vi.spyOn(aiTransport, 'request').mockImplementation(async ({ body }) => {
      sent.push(String(body));
      const turn = await turns.shift()!();
      const text = JSON.stringify(turn);
      const content = Array.isArray(turn)
        ? turn.map(([name, input], id) => ({
            type: 'tool_use',
            id: `${id}`,
            name,
            input,
          }))
        : [{ type: 'text', text }];
      const answer =
        provider === 'anthropic'
          ? { content }
          : { choices: [{ message: { content: text } }] };
      return { status: 200, headers: {}, body: JSON.stringify(answer) };
    });
  }
  const offered = (at: number) =>
    (JSON.parse(sent[at]!) as { tools: { name: string }[] }).tools.map(
      ({ name }) => name,
    );

  const use = (providerId: string) =>
    configureAgentProvider({ providerId, model: 'test', key: 'k' });
  beforeEach(() => {
    localStorage.clear();
    useAgentStore.setState({ runs: [], activeRunId: null });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const id of ['anthropic', 'openai']) await secrets.remove(secretKeyFor(id));
  });

  const finish = ['finish', { outcomeAchieved: true, summary: 'Done.', notNeeded: [] }];
  const task = { taskId: 'eval-task-ps3' };
  const planned = (tool: string) => ({
    summary: 'Tick it off.',
    complexity: 'simple',
    steps: [{ description: 'Look.', expectedTools: [tool], noteIds: [] }],
  });
  const completeTask = selectAgentCases(['complete-task'])[0]!;

  it('gets a missing tool by asking, in the same turn', async () => {
    await use('anthropic');
    play('anthropic', [
      () => planned('list_notes'),
      () => [['more_tools', { names: ['complete_task'] }]],
      () => [['complete_task', { ...task, rationale: 'Ticking it off.' }]],
      () => [finish],
    ]);
    const result = await runAgentCase(completeTask);
    expect(result).toMatchObject({ passed: true, toolCalls: 1, failedCalls: 0 });
    expect(offered(1)).not.toContain('complete_task');
    expect(offered(2)).toContain('complete_task');
  });

  it('does the same over the JSON document', async () => {
    await use('openai');
    play('openai', [
      () => planned('list_notes'),
      () => ({
        action: 'tool',
        tool: 'more_tools',
        arguments: { names: ['complete_task'] },
      }),
      () => ({
        action: 'tool',
        tool: 'complete_task',
        arguments: task,
        rationale: 'Now.',
      }),
      () => ({ action: 'done', outcomeAchieved: true, summary: 'Done.' }),
    ]);
    const result = await runAgentCase(completeTask, { forceJson: true });
    expect(result).toMatchObject({ passed: true, toolCalls: 1, failedCalls: 0 });
  });

  it('starts a skill with its reads made, and ends it in two turns', async () => {
    await use('anthropic');
    await seedEvaluationLibrary();
    const noteId = 'eval-lecture-7';
    const { updatedAt } = (await library.getNote(noteId))!;
    play('anthropic', [
      () => [
        [
          'manage_tags',
          {
            notes: [{ noteId, baseUpdatedAt: updatedAt }],
            add: ['topic:waves'],
            rename: [],
          },
        ],
        ['create_task', { title: 'Problem set 4', noteIds: [noteId] }],
      ],
      () => [['finish', { ...(finish[1] as object), notNeeded: ['organize'] }]],
    ]);
    const planned = await planAgentSkillCommand({ skill: 'afterLecture', noteId });
    if (!planned.ok) throw new Error(planned.message);
    const run = await runAgentCommand(planned.value.id);
    if (!run.ok) throw new Error(run.message);
    expect(run.value.calls.map(({ tool }) => tool)).toEqual([
      'read_note',
      'manage_tags',
      'create_task',
    ]);
    // The model decides with the note's text already in front of it.
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('Fourier');
    expect(run.value.status).toBe('completed');
  });
});
