/**
 * The provider catalogue.
 *
 * Three wire protocols cover every provider worth shipping: Anthropic's
 * Messages API, the OpenAI chat-completions shape that most of the industry
 * cloned, and Gemini's. So a "provider" here is mostly a base URL, an auth
 * header, and a handful of quirks — which is why adding Mistral, or a
 * self-hosted vLLM box, is an entry in a table rather than a new module.
 *
 * Model lists are *suggestions*. They go into a datalist, never a closed
 * select: a catalogue baked into a desktop app is stale the week after it
 * ships, and a student who wants a model released yesterday should be able to
 * type its id rather than wait for us. `defaultModel` is only what a freshly
 * configured provider starts on.
 */
export type AiProtocol = 'anthropic' | 'openai' | 'gemini';

export interface ProviderDefinition {
  id: string;
  label: string;
  protocol: AiProtocol;
  /** Includes the version segment, so a custom endpoint can point anywhere. */
  defaultBaseUrl: string;
  /** Local runtimes authenticate by being on loopback and nothing else. */
  requiresKey: boolean;
  /** Whether Settings lets the user rewrite the base URL. */
  editableBaseUrl: boolean;
  models: string[];
  defaultModel: string;
  /** User-facing names for protocol-level model ids that are not meaningful
   * outside the provider's API. The raw id remains the value sent on calls. */
  modelLabels?: Record<string, string>;
  /** A feature that should start on a different model than `defaultModel`,
   * because one provider's best all-rounder is not its best tool-caller. Only
   * a starting point, like `defaultModel`: the user's own choice always wins. */
  featureDefaults?: Partial<Record<AiFeature, string>>;
  /** The models measured as good for a feature, best first. They only lead its
   * suggestions in Settings; nothing is chosen by being listed. */
  featureSuggestions?: Partial<Record<AiFeature, string[]>>;
  /** Where to go and get a key. Opened in the system browser, never in-app. */
  keyUrl?: string;
  /** Hard context window shared by input and output. Unset means the global
   * input ceiling is the only limit NotaBene needs to enforce. */
  contextTokens?: number;
  /** Provider-specific estimator calibration. Defaults to the conservative
   * English/French average used for hosted models. */
  charsPerToken?: number;
  /**
   * Whether the agent may use native function calling (plan §3.2, item 2).
   * Declared per provider rather than probed: a local runtime supports it per
   * model, and a guess that fails mid-run costs the student the run. Absent
   * means the JSON decision document, which every provider handles.
   */
  nativeTools?: boolean;
  /**
   * The provider serves the OpenAI Responses format at `${baseUrl}/responses`
   * with the same key. Only calls that ask for it (`AiCall.responses` — the
   * agent's) go there; every other feature keeps chat completions.
   */
  responsesApi?: boolean;
  quirks?: ProviderQuirks;
}

export interface ProviderQuirks {
  /** OpenAI renamed the field and rejects the old one on newer models. */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  /** Newer reasoning models accept only their default sampling behavior, and
   * may answer a request that sets a temperature with a 400. */
  sendTemperature?: boolean;
  /** Mistral's model defaults can use nucleus sampling, which its greedy
   * sampler rejects at temperature zero unless `top_p` is explicitly 1. */
  explicitGreedyTopP?: boolean;
  /** Not every OpenAI-compatible server implements `response_format`; asking
   * an Ollama build that does not for one is a hard error, not a downgrade.
   * LM Studio is the sharper case: it implements the field but accepts only
   * `json_schema` and `text`, and answers `json_object` with a 400. */
  jsonMode?: boolean;
  /** Prefer `response_format: json_schema` when a structured call supplies a
   * schema. Kept provider-specific so existing cloud request shapes do not
   * change merely because one local runtime needs stronger guidance. */
  jsonSchemaMode?: boolean;
  /** Whether that schema may be sent as `strict`. Strict validation rejects
   * schemas a permissive reader accepts — a union at the root, most of all —
   * so a provider that enforces the strict subset gets the schema as guidance
   * instead of as a contract. Defaults to true. */
  jsonSchemaStrict?: boolean;
  /** Some compatible servers stream when this field is omitted, even on a
   * whole-response request. */
  explicitStream?: boolean;
}

export const AI_PROVIDERS: ProviderDefinition[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    requiresKey: true,
    editableBaseUrl: false,
    models: [
      'claude-fable-5',
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-haiku-4-5-20251001',
    ],
    defaultModel: 'claude-sonnet-5',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    nativeTools: true,
    quirks: { sendTemperature: false },
  },
  {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    editableBaseUrl: false,
    models: ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.6'],
    defaultModel: 'gpt-5.6-terra',
    keyUrl: 'https://platform.openai.com/api-keys',
    nativeTools: true,
    quirks: { maxTokensField: 'max_completion_tokens', sendTemperature: false },
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    requiresKey: true,
    editableBaseUrl: false,
    // The `-latest` aliases on purpose: they keep pointing at the current
    // generation, which is the right default for a list we cannot update
    // between releases.
    models: [
      // Mistral 5, pinned to the API's own ids: "5 Flash" is `5-0` there,
      // and no `-latest` alias is published. Both read images.
      'mistral-5-0-flash',
      'mistral-5-0-nano',
      // Large 4 is a public preview with its own explicit API names.
      'mistral-large-4',
      'mistral-large-4-0',
      'mistral-large-latest',
      'mistral-large-2512',
      'mistral-medium-latest',
      'mistral-medium-3-5',
      'mistral-small-latest',
      'mistral-small-2603',
      // Z.ai's open-weight GLM, served by Mistral in Europe. Third-party, so
      // it carries no `-latest` alias and is pinned to the published id.
      'zai-glm-5-3',
      // About a ninth of GLM 5.3's price, for the same tool calls.
      'zai-glm-5-3-flash',
      'zai-glm-5-2',
      // DeepSeek's open-weight Flash, a public preview at Mistral. Pinned to
      // its dated id, which is the only one published.
      'deepseek-v4-1-flash-1017',
    ],
    defaultModel: 'mistral-medium-latest',
    // The Agent lives on tool calls. Measured 2026-10-28 on `pnpm eval:agent`,
    // DeepSeek V4.1 Flash finished every case twice running, at the lowest
    // cost and time of the four Mistral serves; GLM 5.3 reached 87–93 %.
    // The lecture review: 12 of 12 planted points and nothing invented, three
    // runs of `pnpm eval:review` on 2026-11-29. Large 4 is as good but takes
    // six times as long, so it is the one offered next.
    featureDefaults: {
      agent: 'deepseek-v4-1-flash-1017',
      review: 'deepseek-v4-1-flash-1017',
    },
    featureSuggestions: { review: ['deepseek-v4-1-flash-1017', 'mistral-large-4'] },
    keyUrl: 'https://console.mistral.ai/api-keys',
    // Schemas are sent unstrict: the agent's decision schema is a union at the
    // root, which the strict subset does not allow. A third-party model served
    // here may also not implement the field at all, which `runStructured`
    // recovers from by asking again in plain JSON mode.
    nativeTools: true,
    // The agent's plans, turns and progress summaries go to `/v1/responses`,
    // which Mistral serves for all its text models.
    responsesApi: true,
    quirks: {
      jsonSchemaMode: true,
      jsonSchemaStrict: false,
      explicitGreedyTopP: true,
    },
  },
  {
    id: 'albert',
    label: 'Albert API',
    protocol: 'openai',
    defaultBaseUrl: 'https://albert.api.etalab.gouv.fr/v1',
    requiresKey: true,
    editableBaseUrl: false,
    // Albert maintains these aliases across model migrations. Only chat
    // models belong here; Whisper, embeddings and OCR use separate endpoints.
    models: [
      'openweight-medium',
      'openweight-large',
      'openweight-small',
      'gpt-oss-120b',
      'ministral-3-8b-instruct-2512',
      'gemma-4-31b-it',
      'deepseek-v4-flash',
    ],
    defaultModel: 'openweight-medium',
    featureDefaults: { agent: 'openweight-large' },
    keyUrl: 'https://albert.api.etalab.gouv.fr',
    // Conservative shared ceiling for the suggested general-purpose models.
    contextTokens: 128_000,
    nativeTools: true,
    quirks: { jsonSchemaMode: true, jsonSchemaStrict: false, explicitStream: true },
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresKey: true,
    editableBaseUrl: false,
    models: [
      'gemini-helium',
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite',
    ],
    // Helium leads the suggestions but is not the default: changing what an
    // existing setup is billed for is the student's call. It thinks at `high`
    // unless a call asks for less (`GEMINI_REASONING` in budgets.ts).
    defaultModel: 'gemini-3.8-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
    nativeTools: true,
    quirks: { sendTemperature: false },
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    editableBaseUrl: false,
    models: [
      'anthropic/claude-sonnet-5',
      'openai/gpt-5.6-sol',
      'openai/gpt-5.6-terra',
      'openai/gpt-5.6-luna',
      'mistralai/mistral-medium-3-5',
      'google/gemini-3.8-flash',
      'google/gemini-3.5-flash-lite',
    ],
    defaultModel: 'anthropic/claude-sonnet-5',
    keyUrl: 'https://openrouter.ai/keys',
    nativeTools: true,
  },
  {
    id: 'ollama',
    label: 'Ollama',
    protocol: 'openai',
    defaultBaseUrl: 'http://localhost:11434/v1',
    requiresKey: false,
    editableBaseUrl: true,
    models: ['llama3.2', 'qwen2.5', 'mistral', 'gemma3'],
    defaultModel: 'llama3.2',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    protocol: 'openai',
    defaultBaseUrl: 'http://localhost:1234/v1',
    requiresKey: false,
    editableBaseUrl: true,
    models: [],
    defaultModel: '',
    // LM Studio accepts `json_schema` rather than the `json_object` used by
    // most OpenAI-compatible servers. Calls without an explicit schema still
    // rely on their prompt and downstream validation.
    quirks: { jsonMode: false, jsonSchemaMode: true },
  },
  {
    id: 'apple',
    label: 'Apple Intelligence (on-device)',
    protocol: 'openai',
    defaultBaseUrl: 'http://127.0.0.1:1976/v1',
    requiresKey: false,
    editableBaseUrl: false,
    models: ['system'],
    defaultModel: 'system',
    modelLabels: { system: 'Apple Intelligence (AFM 3)' },
    contextTokens: 8_192,
    charsPerToken: 5,
    // `fm serve` rejects json_object, honours json_schema, and streams when
    // the stream field is absent rather than false.
    quirks: { jsonMode: false, jsonSchemaMode: true, explicitStream: true },
  },
  {
    id: 'custom',
    label: 'OpenAI-compatible',
    protocol: 'openai',
    defaultBaseUrl: '',
    requiresKey: true,
    editableBaseUrl: true,
    models: [],
    defaultModel: '',
  },
];

const BY_ID = new Map(AI_PROVIDERS.map((provider) => [provider.id, provider]));

export function providerById(id: string): ProviderDefinition | undefined {
  return BY_ID.get(id);
}

/** Keep transport identifiers out of user-facing model labels without ever
 * changing the value sent to the provider. */
export function modelDisplayName(definition: ProviderDefinition, model: string): string {
  return definition.modelLabels?.[model] ?? model;
}

/** The Keychain account name a provider's key is stored under. Prefixed so a
 * future non-AI secret cannot collide with a provider id. */
export function secretKeyFor(providerId: string): string {
  return `ai.${providerId}.apiKey`;
}

/** The features that pick their own model. `default` is the fallback every
 * other feature resolves through, so a user who configures one provider gets a
 * working app without visiting a matrix. */
export const AI_FEATURES = [
  'default',
  'rewrite',
  'synthesis',
  'ask',
  'mindMap',
  'diagram',
  'imageDrawing',
  'define',
  'vocabulary',
  'proofread',
  'flashcards',
  'podcast',
  'importFormat',
  'agent',
  'tasks',
  'review',
] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

/** The smallest context in which a feature can deliver what its UI promises. */
export const AI_FEATURE_MIN_CONTEXT: Partial<Record<AiFeature, number>> = {
  // A hundred and fifty words with an excerpt each, a pasted syllabus, and a
  // 8,192-token answer: past what an 8K on-device window holds.
  vocabulary: 16_000,
  synthesis: 32_000,
  podcast: 32_000,
  importFormat: 32_000,
  agent: 64_000,
};
