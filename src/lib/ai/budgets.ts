import type { AiCall, ResolvedProvider } from './protocols';

/** Reasoning and the visible answer share the provider's output allowance.
 * Keep room for both, even when the requested answer itself is short. The
 * client still clamps output to the space left in a small context window. */
export const DEFAULT_OUTPUT_TOKENS = 8_192;
export const VISUALIZATION_OUTPUT_TOKENS = 16_384;

/** How hard the agent should think, as the student chooses it in Settings.
 * Translated per model, because no two models accept the same levels. */
export const AGENT_REASONING_LEVELS = ['auto', 'light', 'thorough'] as const;
export type AgentReasoning = (typeof AGENT_REASONING_LEVELS)[number];

type Effort = NonNullable<AiCall['reasoningEffort']>;

/** Mistral's models that cannot switch reasoning off and default to `high`.
 * Their lightest level is `low`; `none` is not one of them. */
const MISTRAL_ALWAYS_REASONING_MODELS = [
  'mistral-5-0-flash',
  'mistral-5-0-nano',
  'mistral-large-4',
  'mistral-large-4-0',
];

/**
 * The levels each hosted model accepts — an unsupported one is a 400, not a
 * downgrade. Initially probed against `/v1/responses` on 2026-10-28; Large 4's
 * preview `none` became `low` (confirmed in Mistral's reasoning docs and a
 * chat-completions 400 on 2026-10-30). Mistral 5's levels come from
 * Mistral's model cards (low, high, max; 2026-12-17), not from a probe.
 * `auto` is what the structured features send unasked; `light` is the least
 * the model allows, `thorough` the most worth paying for.
 * https://docs.mistral.ai/studio/conversations/reasoning
 */
const MISTRAL_REASONING: Record<string, Record<AgentReasoning, Effort>> = {
  'zai-glm-5-3': { auto: 'low', light: 'low', thorough: 'high' },
  'zai-glm-5-3-flash': { auto: 'low', light: 'low', thorough: 'high' },
  'deepseek-v4-1-flash-1017': { auto: 'low', light: 'none', thorough: 'high' },
  ...Object.fromEntries(
    MISTRAL_ALWAYS_REASONING_MODELS.map((model) => [
      model,
      { auto: 'low', light: 'low', thorough: 'high' } as const,
    ]),
  ),
  ...Object.fromEntries(
    ['mistral-medium-3-5', 'mistral-small-latest', 'mistral-small-2603'].map((model) => [
      model,
      { auto: 'none', light: 'none', thorough: 'high' } as const,
    ]),
  ),
};

/**
 * Gemini models whose thinking level NotaBene sets, on generateContent's
 * `thinkingConfig.thinkingLevel`. Gemini Helium (2026-12) thinks at `high`
 * unless told otherwise, the cost of a deep answer on every small edit, so the
 * structured features ask for `low`. The wire spelling is Gemini's own:
 * `none` is sent as `minimal`, which is near-off rather than off, and `max` as
 * `xhigh` (`geminiThinkingLevel` in `protocols.ts`). Other Gemini models keep
 * their own default, as before.
 * https://aistudio.google.com/docs/whats-new-gemini-helium
 */
const GEMINI_REASONING: Record<string, Record<AgentReasoning, Effort>> = {
  'gemini-helium': { auto: 'low', light: 'none', thorough: 'high' },
};

/** Models that always think and default to a deep level, even for a small
 * edit: Large 4 and Mistral 5 at `high`, Gemini Helium likewise. */
function alwaysReasonsDeeply(provider: ResolvedProvider): boolean {
  const id = provider.definition?.id;
  if (id === 'mistral') return MISTRAL_ALWAYS_REASONING_MODELS.includes(provider.model);
  if (id === 'gemini') return provider.model in GEMINI_REASONING;
  return false;
}

/** Only send levels already supported by these specific hosted models. */
export function structuredReasoningEffort(
  provider: ResolvedProvider,
): AiCall['reasoningEffort'] {
  return reasoningEffortFor(provider, 'auto');
}

/** The lightest level, for a small edit, on models that would otherwise
 * think hard about it; `undefined` everywhere else. */
export function quickReasoningEffort(
  provider: ResolvedProvider,
): AiCall['reasoningEffort'] {
  if (!alwaysReasonsDeeply(provider)) return undefined;
  return reasoningEffortFor(provider, 'light');
}

/** The level to send for a reasoning choice, or `undefined` where the model
 * picks its own — any provider without a table, and any model not in one. */
export function reasoningEffortFor(
  provider: ResolvedProvider,
  choice: AgentReasoning,
): AiCall['reasoningEffort'] {
  switch (provider.definition?.id) {
    case 'mistral':
      return MISTRAL_REASONING[provider.model]?.[choice];
    case 'gemini':
      return GEMINI_REASONING[provider.model]?.[choice];
    default:
      return undefined;
  }
}

/**
 * The level for a call that names none. Mistral's models keep their own
 * default, which every feature was measured against. Gemini Helium's own
 * default is `high`, and its thinking is billed as output and shares the
 * call's output allowance, so a feature that never asked for depth (wide-scope
 * Ask, a rewrite) gets `auto`'s level rather than paying for `high` and risking
 * truncation at `DEFAULT_OUTPUT_TOKENS`. Taken from Google's Helium notes
 * (2026-12), not from a probe.
 */
export function defaultReasoningEffort(
  provider: ResolvedProvider | undefined,
): AiCall['reasoningEffort'] {
  if (provider?.definition?.id !== 'gemini') return undefined;
  return GEMINI_REASONING[provider.model]?.auto;
}

/** Conservative input estimate for one bounded vision image. */
export const IMAGE_INPUT_TOKENS = 4_096;
