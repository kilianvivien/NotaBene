/**
 * The agent evaluation's JSON-decision path, offline and deterministic.
 *
 * `pnpm eval:agent` measures real models and costs money; the JSON decision
 * document (`NOTABENE_AGENT_EVAL_MODE=json`, and every provider without
 * native calls) had never been measured at all. Here a scripted model plays
 * each turn as a JSON document over the real transport shape, the run goes
 * through the same runner the live evaluation uses, and the case's own
 * `check` scores the library afterwards. Free, so it runs in `pnpm test`.
 *
 * What this proves is the harness and the JSON path — planning, decision
 * parsing, a refused call recovered from, a stuck run ended, a staged write
 * applied — not that any model would choose these calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiTransport, library, secrets } from '@/lib/adapters';
import type { AiRequest } from '@/lib/adapters/ai/AiTransport';
import { useAgentStore } from '@/lib/state/agentStore';
import { secretKeyFor } from './providers';
import {
  configureAgentProvider,
  runAgentCase,
  selectAgentCases,
} from './agentEvaluationRunner';
import { estimateAgentCases } from './agentEvaluationRunner';
import { CARNOT_DIAGRAM_ASSET_ID } from './fixtures/agentEvaluationImage';

const drawing = vi.hoisted(() => ({ requestImageDrawing: vi.fn() }));
vi.mock('@/lib/images/vision', () => ({
  imageForVision: async () => ({ mimeType: 'image/png', data: 'aW1hZ2U=' }),
}));
vi.mock('@/lib/ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai')>()),
  ...drawing,
}));

type Turn = (request: { system: string; user: string }) => Promise<unknown> | unknown;

/** An OpenAI-shaped answer carrying one JSON document, with usage. */
function reply(content: unknown) {
  return {
    status: 200,
    headers: {},
    body: JSON.stringify({
      choices: [
        {
          message: {
            content: typeof content === 'string' ? content : JSON.stringify(content),
          },
        },
      ],
      usage: { prompt_tokens: 1_000, completion_tokens: 100 },
    }),
  };
}

/** Plays `turns` in order — the plan first — and records what was sent. */
function script(turns: Turn[]) {
  const sent: string[] = [];
  vi.spyOn(aiTransport, 'request').mockImplementation(async (request: AiRequest) => {
    const body = JSON.parse(String(request.body)) as {
      messages?: { role: string; content: unknown }[];
    };
    const text = (role: string) =>
      (body.messages ?? [])
        .filter((message) => message.role === role)
        .map((message) =>
          typeof message.content === 'string'
            ? message.content
            : JSON.stringify(message.content),
        )
        .join('\n');
    sent.push(String(request.body));
    const turn = turns.shift();
    if (!turn) throw new Error(`the script ran out at call ${sent.length}`);
    return reply(await turn({ system: text('system'), user: text('user') }));
  });
  return sent;
}

const plan =
  (tools: string[][], complexity: 'simple' | 'complex' = 'simple') =>
  () => ({
    summary: 'Do what was asked.',
    complexity,
    steps: tools.map((expectedTools, index) => ({
      description: `Step ${index + 1}.`,
      expectedTools,
      noteIds: [],
    })),
  });
const tool = (name: string, args: Record<string, unknown>) => ({
  action: 'tool',
  tool: name,
  arguments: args,
  rationale: `Calling ${name}.`,
});
const done = { action: 'done', outcomeAchieved: true, summary: 'Done.' };
const updatedAt = async (noteId: string) => (await library.getNote(noteId))!.updatedAt;

beforeEach(async () => {
  localStorage.clear();
  useAgentStore.setState({ runs: [], activeRunId: null });
  await configureAgentProvider({ providerId: 'openai', model: 'gpt-test', key: 'k' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  drawing.requestImageDrawing.mockReset();
  await secrets.remove(secretKeyFor('openai'));
});

const one = (id: string) => selectAgentCases([id])[0]!;

describe('the JSON decision path, scripted', () => {
  it('completes a task in one call', async () => {
    const sent = script([
      plan([['complete_task']]),
      () => tool('complete_task', { taskId: 'eval-task-ps3' }),
      () => done,
    ]);
    const result = await runAgentCase(one('complete-task'), { forceJson: true });
    expect(result).toMatchObject({ passed: true, toolCalls: 1, failedCalls: 0 });
    // JSON mode: the guide in the prompt, never native tool definitions.
    expect(sent.some((body) => body.includes('"tools"'))).toBe(false);
    expect(result.tokensUsed).toBeGreaterThan(0);
  });

  it('reads before it writes, and appends without losing the note', async () => {
    script([
      plan([['read_note'], ['update_note']]),
      () => tool('read_note', { noteId: 'eval-reading-notes', format: 'markdown' }),
      async () =>
        tool('update_note', {
          noteId: 'eval-reading-notes',
          baseUpdatedAt: await updatedAt('eval-reading-notes'),
          appendMarkdown: 'Reviewed on 2026-09-27',
        }),
      () => done,
    ]);
    const result = await runAgentCase(one('append-line'), { forceJson: true });
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('finds related notes and links them (find_related)', async () => {
    script([
      plan([['find_related'], ['update_note']]),
      () => tool('find_related', { noteId: 'eval-heat-engines' }),
      async ({ user }) => {
        // The related note reached the model as a row with its reason.
        expect(user).toContain('eval-entropy');
        return tool('update_note', {
          noteId: 'eval-heat-engines',
          baseUpdatedAt: await updatedAt('eval-heat-engines'),
          appendMarkdown: 'See also [[Entropy and the second law|eval-entropy]]',
        });
      },
      () => done,
    ]);
    const result = await runAgentCase(one('related-see-also'), { forceJson: true });
    expect(result.failures).toEqual([]);
  });

  it('redraws a photographed diagram beside it (image reconstruction)', async () => {
    drawing.requestImageDrawing.mockResolvedValue({
      plan: {
        title: 'Carnot engine',
        warnings: [],
        elements: [
          { type: 'text', x: 0, y: 0, text: 'Hot reservoir (Th)' },
          { type: 'text', x: 0, y: 200, text: 'Cold reservoir (Tc)' },
        ],
      },
      scene: {
        data: {
          elements: [
            { type: 'text', text: 'Hot reservoir (Th)' },
            { type: 'text', text: 'Cold reservoir (Tc)' },
          ],
          appState: {},
          files: {},
        },
        svg: '<svg />',
      },
    });
    script([
      plan([['read_note'], ['visualize_note']]),
      () => tool('read_note', { noteId: 'eval-carnot', format: 'markdown' }),
      async ({ user }) => {
        expect(user).toContain(CARNOT_DIAGRAM_ASSET_ID);
        return tool('visualize_note', {
          noteId: 'eval-carnot',
          baseUpdatedAt: await updatedAt('eval-carnot'),
          imageAssetId: CARNOT_DIAGRAM_ASSET_ID,
        });
      },
      () => done,
    ]);
    const result = await runAgentCase(one('redraw-a-diagram'), { forceJson: true });
    expect(result.failures).toEqual([]);
    expect(drawing.requestImageDrawing).toHaveBeenCalledOnce();
  });

  it('recovers from a decision wrapped in prose and a refused call', async () => {
    script([
      plan([['complete_task']]),
      // A local model's habit: the document inside a sentence and a fence.
      () =>
        `Sure, here is my decision:\n\`\`\`json\n${JSON.stringify(tool('complete_task', { taskId: 'no-such-task' }))}\n\`\`\``,
      () => tool('complete_task', { taskId: 'eval-task-ps3' }),
      () => done,
    ]);
    const result = await runAgentCase(one('complete-task'), { forceJson: true });
    expect(result).toMatchObject({ passed: true, toolCalls: 2, failedCalls: 1 });
  });

  it('ends a run that repeats the same failing call, and the case fails', async () => {
    const again = () => tool('complete_task', { taskId: 'no-such-task' });
    script([plan([['complete_task']]), again, again, again, again, again]);
    const result = await runAgentCase(one('complete-task'), { forceJson: true });
    expect(result.passed).toBe(false);
    expect(result.failures.join(' ')).toMatch(/run (failed|stopped)/);
    expect(result.toolCalls).toBe(3);
  });

  it('stops a case at the token ceiling the evaluation gives it', async () => {
    script([
      plan([['read_note'], ['update_note']]),
      () => tool('read_note', { noteId: 'eval-reading-notes', format: 'markdown' }),
      () => tool('read_note', { noteId: 'eval-reading-notes', format: 'blocks' }),
      () => done,
    ]);
    const result = await runAgentCase(one('append-line'), {
      forceJson: true,
      tokenCeiling: 1_500,
    });
    expect(result.passed).toBe(false);
    expect(result.tokensUsed).toBeLessThanOrEqual(2_300);
  });
});

describe('the evaluation harness', () => {
  it('refuses a case id that names nothing, rather than running none', () => {
    expect(() => selectAgentCases(['move-a-paragraph', 'move-a-paragrpah'])).toThrow(
      /no evaluation case move-a-paragrpah/,
    );
    expect(selectAgentCases(undefined).length).toBeGreaterThan(20);
  });

  it('estimates without sending anything, native costing more than JSON', () => {
    const send = vi.spyOn(aiTransport, 'request');
    const cases = selectAgentCases(['move-a-paragraph', 'summary-box']);
    const native = estimateAgentCases(cases, { native: true });
    const json = estimateAgentCases(cases, { native: false });
    expect(native.map((entry) => entry.caseId)).toEqual([
      'summary-box',
      'move-a-paragraph',
    ]);
    expect(native[0]!.tokens).toBeGreaterThan(json[0]!.tokens);
    expect(send).not.toHaveBeenCalled();
  });
});
