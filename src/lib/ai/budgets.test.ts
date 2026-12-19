import { describe, expect, it } from 'vitest';
import { migrateSettings } from '@/lib/state/settingsStore';
import {
  defaultReasoningEffort,
  quickReasoningEffort,
  reasoningEffortFor,
  structuredReasoningEffort,
} from './budgets';
import type { ResolvedProvider } from './protocols';
import { providerById } from './providers';

function on(providerId: string, model: string): ResolvedProvider {
  const definition = providerById(providerId)!;
  return { definition, baseUrl: definition.defaultBaseUrl, apiKey: 'k', model };
}

describe('agent reasoning', () => {
  // Keep each model's supported levels separate: Large 4 renamed its preview
  // `none` to `low`, while Small and Medium still accept `none`.
  it.each([
    ['zai-glm-5-3', 'low', 'low', 'high'],
    ['zai-glm-5-3-flash', 'low', 'low', 'high'],
    ['deepseek-v4-1-flash-1017', 'low', 'none', 'high'],
    ['mistral-5-0-flash', 'low', 'low', 'high'],
    ['mistral-5-0-nano', 'low', 'low', 'high'],
    ['mistral-large-4', 'low', 'low', 'high'],
    ['mistral-large-4-0', 'low', 'low', 'high'],
    ['mistral-medium-3-5', 'none', 'none', 'high'],
    ['mistral-small-latest', 'none', 'none', 'high'],
    ['mistral-small-2603', 'none', 'none', 'high'],
  ])('sends %s only levels it accepts', (model, auto, light, thorough) => {
    const provider = on('mistral', model);
    expect(reasoningEffortFor(provider, 'auto')).toBe(auto);
    expect(reasoningEffortFor(provider, 'light')).toBe(light);
    expect(reasoningEffortFor(provider, 'thorough')).toBe(thorough);
    expect(structuredReasoningEffort(provider)).toBe(auto);
  });

  it('asks Gemini Helium for less than its default high thinking', () => {
    const helium = on('gemini', 'gemini-helium');
    expect(reasoningEffortFor(helium, 'auto')).toBe('low');
    expect(reasoningEffortFor(helium, 'light')).toBe('none');
    expect(reasoningEffortFor(helium, 'thorough')).toBe('high');
    expect(quickReasoningEffort(helium)).toBe('none');
    // Earlier Gemini models keep their own default, as before.
    expect(
      reasoningEffortFor(on('gemini', 'gemini-3.8-flash'), 'thorough'),
    ).toBeUndefined();
    expect(quickReasoningEffort(on('gemini', 'gemini-3.8-flash'))).toBeUndefined();
  });

  it("gives a call that names no level Helium's automatic one, and no one else", () => {
    expect(defaultReasoningEffort(on('gemini', 'gemini-helium'))).toBe('low');
    expect(defaultReasoningEffort(on('gemini', 'gemini-3.8-flash'))).toBeUndefined();
    // Mistral's models keep the default every feature was measured against.
    expect(defaultReasoningEffort(on('mistral', 'mistral-large-4'))).toBeUndefined();
  });

  it('leaves every other model to decide for itself', () => {
    expect(
      reasoningEffortFor(on('mistral', 'some-new-model'), 'thorough'),
    ).toBeUndefined();
    expect(
      reasoningEffortFor(on('anthropic', 'claude-sonnet-5'), 'thorough'),
    ).toBeUndefined();
  });

  it('keeps a stored choice and repairs a hand-edited one', () => {
    expect(migrateSettings({ agentReasoning: 'thorough' }).agentReasoning).toBe(
      'thorough',
    );
    expect(migrateSettings({}).agentReasoning).toBe('auto');
    // Review defaults to larger tasks only; only an explicit "always" sticks.
    expect(migrateSettings({}).agentReview).toBe('large');
    expect(migrateSettings({ agentReview: 'always' }).agentReview).toBe('always');
    expect(migrateSettings({ agentReview: 'never' as never }).agentReview).toBe('large');
    expect(migrateSettings({ agentReasoning: 'max' as never }).agentReasoning).toBe(
      'auto',
    );
  });
});
