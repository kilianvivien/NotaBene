import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_TOOL_NAMES, type AgentDecision } from '@/lib/schema';
import { executeToolHandler, TOOL_HANDLERS } from '@/lib/mcp/toolHandlers';
import { providerById } from './providers';
import type { ResolvedProvider } from './protocols';
import {
  AGENT_TOOL_GUIDE,
  AgentBudgetError,
  AgentScopeError,
  requestAgentPlan,
  runAgentLoop,
  type AgentLoopRequest,
  type AgentLoopRuntime,
} from './agent';

const provider: ResolvedProvider = {
  definition: providerById('ollama')!,
  baseUrl: 'http://localhost:11434/v1',
  apiKey: null,
  model: 'qwen2.5',
};

function request(overrides: Partial<AgentLoopRequest> = {}): AgentLoopRequest {
  return {
    provider,
    instruction: 'Inspect the library and finish.',
    scope: { kind: 'library' },
    scopeContext: 'Empty library',
    plan: {
      summary: 'Inspect safely',
      noteReferences: [],
      steps: [
        {
          description: 'Read app state',
          expectedTools: ['get_app_state'],
          noteIds: [],
        },
      ],
    },
    budget: {
      tokenCeiling: 1_000_000,
      toolCallCeiling: 4,
      wallClockMs: 10_000,
    },
    language: 'English',
    executeTool: vi.fn(async () => ({ ok: true as const, value: { ready: true } })),
    ...overrides,
  };
}

function runtime(decisions: AgentDecision[]): AgentLoopRuntime {
  let index = 0;
  return {
    decide: vi.fn(async () => decisions[index++]!),
    now: () => 0,
    newId: () => `call-${index}`,
  };
}

describe('a run that meets its own work', () => {
  const written = (updatedAt: string) => ({
    id: 'note-1',
    title: 'Reading notes',
    updatedAt,
    plainText: 'Chapter 4. Chapter 3.',
    doc: { type: 'doc', content: [] },
    tagIds: [],
  });
  const call = (tool: 'read_note' | 'update_note', extra = {}) => ({
    tool,
    arguments: { noteId: 'note-1', ...extra },
    rationale: 'Because.',
  });
  async function notes(
    turns: AgentDecision[],
    answers: unknown[],
  ): Promise<{ carried: string; executed: number }> {
    let carried = '';
    let turn = 0;
    const executeTool = vi.fn(async () => answers.shift() as never);
    await runAgentLoop(
      request({ executeTool, budget: { ...request().budget, toolCallCeiling: 20 } }),
      {},
      {
        decide: async (_request, transcript) => {
          carried = JSON.stringify(transcript);
          return (
            turns[turn++] ?? { action: 'done', outcomeAchieved: true, summary: 'Done.' }
          );
        },
        now: () => 0,
        newId: () => `call-${turn}`,
      },
    );
    return { carried, executed: executeTool.mock.calls.length };
  }

  it('finishes a second turn after the window becomes hidden', async () => {
    const hidden = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    const turns = runtime([
      { action: 'tool', ...call('read_note') },
      { action: 'done', outcomeAchieved: true, summary: 'Done.' },
    ]);
    try {
      const executeTool = async () => {
        hidden.mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        return { ok: true as const, value: written('v1') };
      };
      await expect(
        runAgentLoop(request({ executeTool }), {}, turns),
      ).resolves.toMatchObject({ outcomeAchieved: true });
      expect(turns.decide).toHaveBeenCalledTimes(2);
      expect(document.visibilityState).toBe('hidden');
    } finally {
      hidden.mockRestore();
    }
  });

  it('is told, on reading a note back, that the change it sees is its own', async () => {
    const read = { ok: true, value: { id: 'note-1', updatedAt: 'v2', markdown: 'x' } };
    const turns: AgentDecision[] = [
      { action: 'tool', ...call('update_note') },
      { action: 'tool', ...call('read_note') },
    ];
    const own = await notes(turns, [{ ok: true, value: written('v2') }, read]);
    expect(own.carried).toContain('this is the result');
    // Somebody else has edited it since: that is not the run's own work.
    const other = await notes(turns, [{ ok: true, value: written('v1') }, read]);
    expect(other.carried).not.toContain('this is the result');
  });

  it('is told which version to send when the conflict is with itself', async () => {
    const conflict = (actualUpdatedAt: string) => ({
      ok: false,
      code: 'conflict',
      message: 'the note changed after it was read',
      details: { noteId: 'note-1', actualUpdatedAt },
    });
    const turns: AgentDecision[] = [
      { action: 'tool', ...call('update_note', { title: 'a' }) },
      { action: 'tool', ...call('update_note', { title: 'b' }) },
    ];
    const saved = { ok: true, value: written('v2') };
    expect((await notes(turns, [saved, conflict('v2')])).carried).toContain(
      'send it with baseUpdatedAt v2',
    );
    // A real conflict still has to be read, never waved through.
    expect((await notes(turns, [saved, conflict('v3')])).carried).not.toContain(
      'send it with',
    );
  });

  it('runs a call once however often one turn repeats it', async () => {
    const { executed } = await notes(
      [
        {
          action: 'batch',
          calls: [call('update_note'), call('update_note'), call('read_note')],
        },
      ],
      [
        { ok: true, value: written('v2') },
        { ok: true, value: written('v2') },
      ],
    );
    expect(executed).toBe(2);
  });

  it('is told where a missing version comes from', async () => {
    const result = await executeToolHandler(
      'update_note',
      { noteId: 'note-1', title: 'x' },
      { source: 'agent' },
    );
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringMatching(/baseUpdatedAt: Required — pass the updatedAt/),
    });
  });
});

describe('in-app agent loop', () => {
  it('constrains LM Studio plans without changing other providers', async () => {
    const { aiTransport } = await import('@/lib/adapters');
    const request = vi.spyOn(aiTransport, 'request').mockResolvedValue({
      status: 200,
      headers: {},
      body: JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: 'Inspect safely',
                steps: [
                  {
                    description: 'Check the current note.',
                    expectedTools: ['read_note'],
                    noteIds: ['note-1'],
                  },
                ],
              }),
            },
          },
        ],
      }),
    });
    const lmStudio: ResolvedProvider = {
      definition: providerById('lmstudio')!,
      baseUrl: 'http://localhost:1234/v1',
      apiKey: null,
      model: 'lfm2.5-2.6b-mlx',
    };

    await requestAgentPlan({
      provider: lmStudio,
      instruction: 'Inspect this note.',
      scope: { kind: 'selection', noteIds: ['note-1'] },
      scopeContext: 'note-1 — Example',
      language: 'English',
    });

    const lmStudioBody = JSON.parse(String(request.mock.calls[0]?.[0].body)) as {
      messages: { content: string }[];
      response_format: { type: string; json_schema: { name: string } };
    };
    expect(lmStudioBody.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'notabene_agent_plan' },
    });
    expect(lmStudioBody.messages[0]?.content).toContain(
      'Never emit native function-call syntax',
    );

    await requestAgentPlan({
      provider,
      instruction: 'Inspect this note.',
      scope: { kind: 'selection', noteIds: ['note-1'] },
      scopeContext: 'note-1 — Example',
      language: 'English',
    });
    const existingProviderBody = JSON.parse(String(request.mock.calls[1]?.[0].body)) as {
      messages: { content: string }[];
      response_format?: unknown;
    };
    expect(existingProviderBody).toHaveProperty('response_format');
    expect(existingProviderBody.messages[0]?.content).not.toContain(
      'Never emit native function-call syntax',
    );
  });

  it('documents the exact nullable location contract for every organize move', () => {
    expect(AGENT_TOOL_GUIDE).toContain(
      'moves?: [{ noteId, baseUpdatedAt, courseId: string|null, sectionId: string|null }]',
    );
    expect(AGENT_TOOL_GUIDE).toContain(
      'Every move must include both courseId and sectionId',
    );
  });

  it('uses exactly the public MCP tool surface', () => {
    expect([...AGENT_TOOL_NAMES].sort()).toEqual(Object.keys(TOOL_HANDLERS).sort());
  });

  it('executes one visible tool at a time and stops on done', async () => {
    const events: string[] = [];
    const input = request({
      onToolStart: ({ decision }) => events.push(`start:${decision.tool}`),
      onToolFinish: ({ decision }) => events.push(`finish:${decision.tool}`),
    });
    const result = await runAgentLoop(
      input,
      {},
      runtime([
        {
          action: 'tool',
          tool: 'get_app_state',
          arguments: {},
          rationale: 'See the current context.',
        },
        {
          action: 'done',
          outcomeAchieved: true,
          summary: 'The library was inspected.',
        },
      ]),
    );

    expect(input.executeTool).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['start:get_app_state', 'finish:get_app_state']);
    expect(result).toMatchObject({ summary: 'The library was inspected.', toolCalls: 1 });
  });

  it('carries a negative outcome check back to the command layer', async () => {
    const result = await runAgentLoop(
      request(),
      {},
      runtime([
        {
          action: 'done',
          outcomeAchieved: false,
          summary: 'The requested destination was not created.',
        },
      ]),
    );
    expect(result).toMatchObject({ outcomeAchieved: false, toolCalls: 0 });
  });

  it('keeps long Markdown reads available without duplicating the document tree', async () => {
    const ending = 'THE END OF THE LONG ARTICLE';
    const markdown = `${'Long source paragraph. '.repeat(2_000)}${ending}`;
    let turn = 0;
    const decisions: AgentLoopRuntime = {
      decide: vi.fn(async (_request, transcript) => {
        if (turn++ === 0) {
          return {
            action: 'tool' as const,
            tool: 'read_note' as const,
            arguments: { noteId: 'note-1' },
            rationale: 'Read the complete article.',
          };
        }
        const carried = JSON.stringify(transcript);
        expect(carried).toContain(ending);
        expect(carried).not.toContain('large-document-tree-marker');
        return {
          action: 'done' as const,
          outcomeAchieved: true,
          summary: 'The complete article was available.',
        };
      }),
      now: () => 0,
      newId: () => 'long-read',
    };

    await expect(
      runAgentLoop(
        request({
          executeTool: async () => ({
            ok: true,
            value: {
              id: 'note-1',
              markdown,
              doc: { type: 'doc', content: ['large-document-tree-marker'] },
            },
          }),
        }),
        {},
        decisions,
      ),
    ).resolves.toMatchObject({ outcomeAchieved: true });
  });

  it('carries one copy of a note that was read twice', async () => {
    const markdown = `${'Source paragraph. '.repeat(3_000)}THE LAST LINE`;
    const reads = [
      {
        action: 'tool' as const,
        tool: 'read_note' as const,
        arguments: { noteId: 'note-1' },
        rationale: 'Read it.',
      },
      {
        action: 'tool' as const,
        tool: 'read_note' as const,
        arguments: { noteId: 'note-1' },
        rationale: 'Read it again after the edit.',
      },
    ];
    let turn = 0;
    let carried = '';
    const decisions: AgentLoopRuntime = {
      decide: vi.fn(async (_request, transcript) => {
        if (turn < reads.length) return reads[turn++]!;
        carried = JSON.stringify(transcript);
        return { action: 'done' as const, outcomeAchieved: true, summary: 'Done.' };
      }),
      now: () => 0,
      newId: () => `read-${turn}`,
    };

    await expect(
      runAgentLoop(
        request({
          executeTool: async () => ({
            ok: true,
            value: { id: 'note-1', title: 'Long note', updatedAt: 'now', markdown },
          }),
        }),
        {},
        decisions,
      ),
    ).resolves.toMatchObject({ outcomeAchieved: true });

    // The newest read keeps its text; the superseded one becomes a stub that
    // still names the note, so the model knows it can read it again.
    expect(carried.split('THE LAST LINE')).toHaveLength(2);
    expect(carried).toContain('bodyOmitted');
    expect(carried).toContain('Long note');
  });

  it('drops whole rows from an oversized listing rather than slicing the JSON', async () => {
    let carried: unknown;
    const decisions: AgentLoopRuntime = {
      decide: vi.fn(async (_request, transcript) => {
        if (transcript.length === 0) {
          return {
            action: 'tool' as const,
            tool: 'list_notes' as const,
            arguments: {},
            rationale: 'See what is there.',
          };
        }
        carried = transcript[0];
        return { action: 'done' as const, outcomeAchieved: true, summary: 'Done.' };
      }),
      now: () => 0,
      newId: () => 'list',
    };

    const rows = Array.from({ length: 400 }, (_entry, index) => ({
      id: `note-${index}`,
      title: `Note ${index}`,
      updatedAt: 'now',
      tagIds: [],
      snippet: 'x'.repeat(1_000),
    }));

    await expect(
      runAgentLoop(
        request({ executeTool: async () => ({ ok: true, value: rows }) }),
        {},
        decisions,
      ),
    ).resolves.toMatchObject({ outcomeAchieved: true });

    const outcome = (
      carried as { outcome: { value: { items: unknown[]; omitted: number } } }
    ).outcome;
    // Whatever survived is still parseable rows, and the count of what did not
    // is reported rather than silently lost.
    expect(Array.isArray(outcome.value.items)).toBe(true);
    expect(outcome.value.items.length).toBeGreaterThan(0);
    expect(outcome.value.items.length + outcome.value.omitted).toBe(400);
    expect(JSON.parse(JSON.stringify(outcome.value.items[0]))).toMatchObject({
      id: 'note-0',
      title: 'Note 0',
    });
    // The snippet is an identification aid, so it is trimmed rather than kept
    // whole for four hundred rows.
    expect((outcome.value.items[0] as { snippet: string }).snippet.length).toBeLessThan(
      250,
    );
  });

  it('enforces token and tool-call ceilings', async () => {
    await expect(
      runAgentLoop(
        request({ budget: { tokenCeiling: 1, toolCallCeiling: 1, wallClockMs: 10_000 } }),
        {},
        runtime([{ action: 'done', outcomeAchieved: false, summary: 'Impossible' }]),
      ),
    ).rejects.toEqual(expect.objectContaining({ limit: 'tokens' }));

    await expect(
      runAgentLoop(
        request({
          budget: { tokenCeiling: 1_000_000, toolCallCeiling: 1, wallClockMs: 10_000 },
        }),
        {},
        runtime([
          { action: 'tool', tool: 'get_app_state', arguments: {}, rationale: 'First.' },
          { action: 'tool', tool: 'list_courses', arguments: {}, rationale: 'Second.' },
        ]),
      ),
    ).rejects.toEqual(expect.objectContaining({ limit: 'tools' }));
  });

  it('propagates cancellation into a tool that is already running', async () => {
    const controller = new AbortController();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const running = runAgentLoop(
      request({
        executeTool: async (_tool, _args, signal) => {
          entered();
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          return { ok: false, code: 'cancelled', message: 'cancelled' };
        },
      }),
      { signal: controller.signal },
      runtime([
        { action: 'tool', tool: 'list_courses', arguments: {}, rationale: 'Inspect.' },
      ]),
    );

    await started;
    controller.abort(new DOMException('cancelled', 'AbortError'));
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('stops immediately on a scope denial instead of asking for a fallback', async () => {
    const executeTool = vi.fn(async () => ({
      ok: false as const,
      code: 'scope_denied',
      message: 'Use All notes.',
      details: { requiredScope: 'library' },
    }));
    const decisions = runtime([
      {
        action: 'tool',
        tool: 'create_course',
        arguments: { name: 'Environment' },
        rationale: 'Create the requested course.',
      },
      {
        action: 'tool',
        tool: 'organize',
        arguments: {},
        rationale: 'Fallback to another course.',
      },
    ]);

    await expect(
      runAgentLoop(request({ executeTool }), {}, decisions),
    ).rejects.toBeInstanceOf(AgentScopeError);
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(decisions.decide).toHaveBeenCalledTimes(1);
  });

  it('stops once wall-clock time is exhausted', async () => {
    let now = 0;
    const clock: AgentLoopRuntime = {
      decide: async () => ({
        action: 'tool',
        tool: 'get_app_state',
        arguments: {},
        rationale: 'Inspect.',
      }),
      now: () => now,
      newId: () => 'call-time',
    };
    const input = request({
      budget: { tokenCeiling: 1_000_000, toolCallCeiling: 4, wallClockMs: 100 },
      executeTool: async () => {
        now = 101;
        return { ok: true, value: {} };
      },
    });

    await expect(runAgentLoop(input, {}, clock)).rejects.toBeInstanceOf(AgentBudgetError);
  });
});

describe.each(['rust', 'typescript'])('%s agent cancellation', (loop) => {
  beforeEach(() => {
    vi.stubEnv('VITE_AGENT_LOOP', loop);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('never sends a decision request for an already stopped run', async () => {
    const controller = new AbortController();
    controller.abort();
    const turns = runtime([{ action: 'done', outcomeAchieved: true, summary: 'Done' }]);
    await expect(
      runAgentLoop(request(), { signal: controller.signal }, turns),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(turns.decide).not.toHaveBeenCalled();
  });

  it('keeps the first receipt but starts no further writes after Stop', async () => {
    const controller = new AbortController();
    const finish = vi.fn();
    const executeTool = vi.fn(async () => {
      controller.abort();
      return { ok: true as const, value: { id: 'saved' } };
    });
    const turns = runtime([
      {
        action: 'batch',
        calls: ['first', 'second'].map((title) => ({
          tool: 'create_note' as const,
          arguments: { title },
          rationale: 'Create notes.',
        })),
      },
    ]);
    await expect(
      runAgentLoop(
        request({ executeTool, onToolFinish: finish }),
        { signal: controller.signal },
        turns,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(executeTool).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ outcome: { ok: true, value: { id: 'saved' } } }),
    );
  });
});
