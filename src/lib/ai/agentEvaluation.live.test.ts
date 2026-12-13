/**
 * The agent evaluation, against a real provider. Skipped unless asked for.
 *
 * It drives the real command layer — planning, the review-free run, scope
 * enforcement, the MCP handlers, the in-memory library — exactly as the panel
 * would, answers the agent's questions from each case, and scores the library
 * afterwards (`agentEvaluationRunner.ts`). Run it by hand with a real key:
 *
 *   NOTABENE_AGENT_EVAL=anthropic NOTABENE_AGENT_EVAL_KEY=sk-… pnpm eval:agent
 *
 * Paid runs are the owner's money. Estimate first; it sends nothing and needs
 * no key:
 *
 *   NOTABENE_AGENT_EVAL=mistral NOTABENE_AGENT_EVAL_ESTIMATE=1 \
 *     NOTABENE_AGENT_EVAL_CASES=move-a-paragraph,summary-box pnpm eval:agent
 *
 * Options:
 * - NOTABENE_AGENT_EVAL_MODEL — the model (default: the provider's agent default)
 * - NOTABENE_AGENT_EVAL_VISION_MODEL — the model `redraw-a-diagram` shows its
 *   picture to (default: the provider's own; a local runtime's agent model)
 * - NOTABENE_AGENT_EVAL_BASE_URL — a local runtime (Ollama, LM Studio, custom)
 * - NOTABENE_AGENT_EVAL_MODE=json — the JSON decision document even where
 *   native calls exist, to compare the two
 * - NOTABENE_AGENT_EVAL_CASES — comma-separated ids; an unknown id is an error
 * - NOTABENE_AGENT_EVAL_SKILLS=1 — compare fixed plans with typed procedures.
 * - NOTABENE_AGENT_EVAL_MAX_TOKENS — stop at this many tokens in all. Each
 *   case runs with what is left as its own ceiling, so a case stops itself
 *   mid-way, and no case starts once it is spent
 * - NOTABENE_AGENT_EVAL_ESTIMATE=1 — print the expected tokens and stop
 * - NOTABENE_AGENT_EVAL_TRACE=1 — every call, as it ran
 *
 * Each case runs once. Results are printed (calls, tokens, time, failures)
 * and written to `agent-eval/`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  formatAgentEvaluation,
  summariseAgentEvaluation,
  type AgentCaseResult,
} from './agentEvaluation';
import {
  configureAgentProvider,
  estimateAgentCases,
  formatAgentEstimate,
  runAgentCase,
  selectAgentCases,
  skillComparisonCases,
} from './agentEvaluationRunner';
import { providerById } from './providers';

// jsdom decodes no pictures and loads no Excalidraw.
vi.mock('@/lib/images/vision', async () => {
  return (await import('./fixtures/agentEvaluationBrowser')).vision;
});
vi.mock('@excalidraw/excalidraw', async () => {
  return (await import('./fixtures/agentEvaluationBrowser')).excalidraw;
});

const providerId = process.env.NOTABENE_AGENT_EVAL;
const forceJson = process.env.NOTABENE_AGENT_EVAL_MODE === 'json';
const estimateOnly = Boolean(process.env.NOTABENE_AGENT_EVAL_ESTIMATE);
const trace = Boolean(process.env.NOTABENE_AGENT_EVAL_TRACE);
const cap = process.env.NOTABENE_AGENT_EVAL_MAX_TOKENS
  ? Number(process.env.NOTABENE_AGENT_EVAL_MAX_TOKENS)
  : undefined;
// Do not accidentally turn a filtered evaluation into six paid calls.
const compareSkills = process.env.NOTABENE_AGENT_EVAL_SKILLS === '1';
if (compareSkills && process.env.NOTABENE_AGENT_EVAL_CASES)
  throw new Error('Choose skills or individual cases');
const cases =
  providerId && compareSkills
    ? skillComparisonCases()
    : providerId
      ? selectAgentCases(
          process.env.NOTABENE_AGENT_EVAL_CASES?.split(',')
            .map((id) => id.trim())
            .filter(Boolean),
        )
      : [];
const results: AgentCaseResult[] = [];
let spent = 0;

describe.skipIf(!providerId || !estimateOnly)('agent evaluation estimate', () => {
  it('prints the expected tokens and sends nothing', () => {
    const definition = providerById(providerId ?? '');
    if (!definition) throw new Error(`unknown provider ${providerId}`);
    const native = Boolean(definition.nativeTools) && !forceJson;
    const model =
      process.env.NOTABENE_AGENT_EVAL_MODEL ??
      definition.featureDefaults?.agent ??
      definition.defaultModel;
    const estimates = estimateAgentCases(cases, {
      native,
      charsPerToken: definition.charsPerToken,
    });
    process.stdout.write(
      `\n${formatAgentEstimate(`${definition.label} ${model} (${native ? 'native' : 'json'})`, estimates, cap)}\n\n`,
    );
    expect(estimates).toHaveLength(cases.length);
  });
});

describe.skipIf(!providerId || estimateOnly)(
  'agent evaluation against a live provider',
  () => {
    let label = '';

    it('configures the provider', async () => {
      if (cap !== undefined && !(cap > 0)) {
        throw new Error('NOTABENE_AGENT_EVAL_MAX_TOKENS must be a positive number');
      }
      label = await configureAgentProvider({
        providerId: providerId!,
        model: process.env.NOTABENE_AGENT_EVAL_MODEL,
        key: process.env.NOTABENE_AGENT_EVAL_KEY,
        visionModel: process.env.NOTABENE_AGENT_EVAL_VISION_MODEL,
        baseUrl: process.env.NOTABENE_AGENT_EVAL_BASE_URL ?? null,
      });
      expect(label).toBeTruthy();
    });

    for (const testCase of cases) {
      it(
        testCase.id,
        async (context) => {
          if (cap !== undefined && spent >= cap) {
            process.stdout.write(`SKIP  ${testCase.id}: the ${cap}-token cap is spent\n`);
            context.skip();
          }
          const result = await runAgentCase(testCase, {
            forceJson,
            trace,
            tokenCeiling: cap === undefined ? undefined : cap - spent,
          });
          spent += result.tokensUsed;
          results.push(result);
        },
        15 * 60_000,
      );
    }

    afterAll(() => {
      if (!results.length) return;
      const summary = summariseAgentEvaluation(
        label,
        forceJson ? 'json' : 'native where supported',
        results,
      );
      process.stdout.write(
        `\n${formatAgentEvaluation(summary)}\n${spent} tokens in all${cap ? ` (cap ${cap})` : ''}\n\n`,
      );
      const directory = resolve(__dirname, '../../../agent-eval');
      mkdirSync(directory, { recursive: true });
      const file = `${label.replace(/[^\w.-]+/g, '-')}-${forceJson ? 'json' : 'native'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      writeFileSync(resolve(directory, file), JSON.stringify(summary, null, 2));
    });
  },
);
