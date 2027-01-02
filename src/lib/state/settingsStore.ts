/** App settings, and the DOM side effects that make them visible. Theme and
 * accent are applied to `<html>` as data attributes so the token sheets swap
 * without a re-render. */
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import {
  AGENT_ENGINES,
  SEARCH_MODELS,
  appSettings,
  appWindow,
  COMPLETION_MIN_PREFIX,
  DEFAULT_SETTINGS,
  DEFAULT_TOOLBAR,
  GRAPH_LIMITS,
  TOOLBAR_TOOL_IDS,
  RECORDING_GAIN,
  LOCAL_MODEL_REVISIONS,
  type AppSettings,
  type CompletionHint,
  type CompletionPresence,
  type TtsEngineId,
  type ToolbarToolId,
} from '@/lib/adapters';
import { AGENT_REASONING_LEVELS } from '@/lib/ai/budgets';
import { normalizeAbbreviations } from '@/lib/notes/abbreviations';

interface SettingsState {
  settings: AppSettings;
  loaded: boolean;

  load(): Promise<void>;
  update(patch: Partial<AppSettings>): Promise<void>;
}

/** The Phase A boolean that `focus` replaces. */
interface LegacyFocusSettings {
  focusMode?: boolean;
}

interface LegacyPodcastSettings {
  voiceId?: string | null;
  rate?: number;
  mode?: AppSettings['podcast']['mode'];
  minutes?: number;
}

/**
 * Migrate the Phase G global voice/rate fields into an engine-scoped speech
 * configuration. Kept pure so migration can be exercised without storage.
 */
/** Engines this build can actually resolve. Anything else in stored settings
 * is from an older version and must not survive into a running config. */
const KNOWN_ENGINES = new Set<TtsEngineId>([
  'system',
  'voxtral-local',
  'kokoro-local',
  'mistral-api',
  'gemini-api',
]);

function isCurrentEngine(
  id: TtsEngineId,
  revisions: AppSettings['speech']['localModelRevisions'],
): boolean {
  if (id !== 'voxtral-local' && id !== 'kokoro-local') return KNOWN_ENGINES.has(id);
  return revisions[id] === LOCAL_MODEL_REVISIONS[id];
}

/** Hand-edited settings reach the typing path, so the prefix is clamped here
 * rather than trusted there. */
function normalizeCompletion(value: unknown): AppSettings['completion'] {
  const stored = (value ?? {}) as Partial<AppSettings['completion']>;
  const minPrefix =
    typeof stored.minPrefix === 'number' && Number.isFinite(stored.minPrefix)
      ? Math.round(
          Math.min(
            COMPLETION_MIN_PREFIX.max,
            Math.max(COMPLETION_MIN_PREFIX.min, stored.minPrefix),
          ),
        )
      : DEFAULT_SETTINGS.completion.minPrefix;
  const defaults = DEFAULT_SETTINGS.completion;
  const flag = (value: unknown, fallback: boolean): boolean =>
    typeof value === 'boolean' ? value : fallback;
  return {
    enabled: flag(stored.enabled, defaults.enabled),
    minPrefix,
    presence: (['quiet', 'balanced', 'eager'] as const).includes(
      stored.presence as CompletionPresence,
    )
      ? (stored.presence as CompletionPresence)
      : defaults.presence,
    fromCurrentNote: flag(stored.fromCurrentNote, defaults.fromCurrentNote),
    learn: flag(stored.learn, defaults.learn),
    hint: (['auto', 'always', 'never'] as const).includes(stored.hint as CompletionHint)
      ? (stored.hint as CompletionHint)
      : defaults.hint,
  };
}

/** Long enough for a page of conventions; every run resends it each turn. */
export const MAX_AGENT_INSTRUCTIONS = 2_000;

/** Known ids, each once, in the stored order. A file from a later build may
 * name a tool this one lacks; dropping it beats refusing the whole bar. An
 * absent or unreadable value is the default bar, an empty list a real choice. */
export function normalizeToolbar(value: unknown): ToolbarToolId[] {
  if (!Array.isArray(value)) return [...DEFAULT_TOOLBAR];
  const known = new Set<string>(TOOLBAR_TOOL_IDS);
  return [
    ...new Set(
      value.filter((id): id is ToolbarToolId => typeof id === 'string' && known.has(id)),
    ),
  ];
}

/** A hand-edited file reaches an engine's own options. */
function normalizePicks(stored: unknown): AppSettings['ownAgentPicks'] {
  const text = (value: unknown) =>
    typeof value === 'string' && value.length <= 200 ? value : undefined;
  return Object.fromEntries(
    AGENT_ENGINES.flatMap((engine) => {
      const picks = (stored as AppSettings['ownAgentPicks'] | undefined)?.[engine];
      if (!picks) return [];
      return [[engine, { model: text(picks.model), effort: text(picks.effort) }]];
    }),
  );
}

function normalizeGraph(value: unknown): AppSettings['graph'] {
  const stored = (value ?? {}) as Partial<AppSettings['graph']>;
  const defaults = DEFAULT_SETTINGS.graph;
  const integer = (key: keyof typeof GRAPH_LIMITS): number => {
    const value = stored[key];
    const range = GRAPH_LIMITS[key];
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.round(Math.min(range.max, Math.max(range.min, value)))
      : defaults[key];
  };
  return {
    showMentions:
      typeof stored.showMentions === 'boolean'
        ? stored.showMentions
        : defaults.showMentions,
    showMeaning:
      typeof stored.showMeaning === 'boolean' ? stored.showMeaning : defaults.showMeaning,
    linkedOnly:
      typeof stored.linkedOnly === 'boolean' ? stored.linkedOnly : defaults.linkedOnly,
    maxNotes: integer('maxNotes'),
    excerptChars: integer('excerptChars'),
    maxSuggestions: integer('maxSuggestions'),
    maxOutputTokens: integer('maxOutputTokens'),
  };
}

export function migrateSettings(stored: Partial<AppSettings>): AppSettings {
  // `focusMode` was a persisted boolean nothing ever read. Concentration mode
  // is window state and stays in `uiStore`; what belongs in settings is how the
  // mode behaves, which is `focus`. Strip the old key so it does not ride along
  // in settings.json forever via the spread below.
  const { focusMode: _legacyFocusMode, ...rest } = stored as Partial<AppSettings> &
    LegacyFocusSettings;
  const legacyPodcast = rest.podcast as
    (Partial<AppSettings['podcast']> & LegacyPodcastSettings) | undefined;
  const storedSpeech = rest.speech;
  const localModelRevisions = storedSpeech?.localModelRevisions ?? {};
  const legacyVoice = legacyPodcast?.voiceId;

  // The removed on-device Voxtral engine could be the saved selection, and a
  // saved id no engine answers to reads to the user as speech being broken.
  const storedEngineId = storedSpeech?.engineId;
  const engineId =
    storedEngineId && isCurrentEngine(storedEngineId, localModelRevisions)
      ? storedEngineId
      : DEFAULT_SETTINGS.speech.engineId;
  const voicesByEngine = Object.fromEntries(
    Object.entries(storedSpeech?.voicesByEngine ?? {}).filter(([id]) =>
      isCurrentEngine(id as TtsEngineId, localModelRevisions),
    ),
  );

  // Backups used to default to off, so every profile written before this
  // change carries `backupSchedule: 'off'` — and the spread below would let
  // that stored value win over the new daily default forever. The flag is what
  // separates "never chose" from "chose off": it is absent exactly once, and a
  // user who turns backups off afterwards stays off.
  const backupSchedule =
    rest.backupDefaultsApplied === undefined && (rest.backupSchedule ?? 'off') === 'off'
      ? DEFAULT_SETTINGS.backupSchedule
      : (rest.backupSchedule ?? DEFAULT_SETTINGS.backupSchedule);

  return {
    ...DEFAULT_SETTINGS,
    ...rest,
    backupSchedule,
    backupDefaultsApplied: true,
    mistralWebSearch: rest.mistralWebSearch === true,
    // A hand-edited file must not hand the planner a novel.
    agentInstructions:
      typeof rest.agentInstructions === 'string'
        ? rest.agentInstructions.slice(0, MAX_AGENT_INSTRUCTIONS)
        : DEFAULT_SETTINGS.agentInstructions,
    agentReasoning: AGENT_REASONING_LEVELS.includes(rest.agentReasoning as never)
      ? (rest.agentReasoning as AppSettings['agentReasoning'])
      : DEFAULT_SETTINGS.agentReasoning,
    agentReview: rest.agentReview === 'always' ? 'always' : DEFAULT_SETTINGS.agentReview,
    agentEngine: AGENT_ENGINES.includes(rest.agentEngine as never)
      ? (rest.agentEngine as AppSettings['agentEngine'])
      : DEFAULT_SETTINGS.agentEngine,
    searchModel: SEARCH_MODELS.includes(rest.searchModel as never)
      ? (rest.searchModel as AppSettings['searchModel'])
      : DEFAULT_SETTINGS.searchModel,
    ownAgentPicks: normalizePicks(rest.ownAgentPicks),
    ownAgentsStarted: AGENT_ENGINES.filter(
      (engine) =>
        Array.isArray(rest.ownAgentsStarted) && rest.ownAgentsStarted.includes(engine),
    ),
    skippedUpdateVersion:
      typeof rest.skippedUpdateVersion === 'string' ? rest.skippedUpdateVersion : null,
    // Hand-edited or older settings files reach the typing path directly.
    abbreviations: normalizeAbbreviations(rest.abbreviations),
    focus: { ...DEFAULT_SETTINGS.focus, ...rest.focus },
    completion: normalizeCompletion(rest.completion),
    graph: normalizeGraph(rest.graph),
    editorToolbar: normalizeToolbar(rest.editorToolbar),
    speech: {
      ...DEFAULT_SETTINGS.speech,
      ...storedSpeech,
      engineId,
      localModelRevisions: Object.fromEntries(
        Object.entries(localModelRevisions).filter(
          ([id, revision]) =>
            (id === 'voxtral-local' || id === 'kokoro-local') &&
            revision === LOCAL_MODEL_REVISIONS[id],
        ),
      ),
      voicesByEngine: {
        ...DEFAULT_SETTINGS.speech.voicesByEngine,
        ...(legacyVoice ? { system: legacyVoice } : {}),
        ...voicesByEngine,
      },
      playbackRate:
        storedSpeech?.playbackRate ??
        (typeof legacyPodcast?.rate === 'number'
          ? legacyPodcast.rate
          : DEFAULT_SETTINGS.speech.playbackRate),
    },
    recording: normalizeRecording(rest.recording),
    imageOptimization: (['off', 'balanced', 'small'] as const).includes(
      rest.imageOptimization as AppSettings['imageOptimization'],
    )
      ? (rest.imageOptimization as AppSettings['imageOptimization'])
      : DEFAULT_SETTINGS.imageOptimization,
    podcast: {
      mode: legacyPodcast?.mode ?? DEFAULT_SETTINGS.podcast.mode,
      minutes: legacyPodcast?.minutes ?? DEFAULT_SETTINGS.podcast.minutes,
    },
  };
}

/** A hand-edited gain of 40 would be a recording of pure distortion. */
function normalizeRecording(
  stored: Partial<AppSettings['recording']> | undefined,
): AppSettings['recording'] {
  const defaults = DEFAULT_SETTINGS.recording;
  const gain = Number(stored?.gain);
  return {
    deviceId:
      typeof stored?.deviceId === 'string' && stored.deviceId ? stored.deviceId : null,
    gain: Number.isFinite(gain)
      ? Math.min(RECORDING_GAIN.max, Math.max(RECORDING_GAIN.min, gain))
      : defaults.gain,
    autoGain: typeof stored?.autoGain === 'boolean' ? stored.autoGain : defaults.autoGain,
    noiseSuppression:
      typeof stored?.noiseSuppression === 'boolean'
        ? stored.noiseSuppression
        : defaults.noiseSuppression,
    quality: stored?.quality === 'compact' ? 'compact' : defaults.quality,
    transcription: normalizeTranscription(stored?.transcription),
  };
}

/** A 1.3 settings file has no transcription block; a hand-edited one may
 * name an engine this build does not have. */
function normalizeTranscription(
  stored: Partial<AppSettings['recording']['transcription']> | undefined,
): AppSettings['recording']['transcription'] {
  const defaults = DEFAULT_SETTINGS.recording.transcription;
  return {
    engineId: (['apple-speech', 'mistral-api', 'albert-api'] as const).includes(
      stored?.engineId as AppSettings['recording']['transcription']['engineId'],
    )
      ? stored!.engineId!
      : defaults.engineId,
    language: (['auto', 'fr', 'en'] as const).includes(
      stored?.language as AppSettings['recording']['transcription']['language'],
    )
      ? stored!.language!
      : defaults.language,
    useCourseVocabulary:
      typeof stored?.useCourseVocabulary === 'boolean'
        ? stored.useCourseVocabulary
        : defaults.useCourseVocabulary,
    // Only an explicit `true` turns it on: a missing or odd value is off.
    live: stored?.live === true,
  };
}

function resolveTheme(theme: AppSettings['theme']): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applySettingsToDom(settings: AppSettings): void {
  const root = document.documentElement;
  root.dataset.theme = resolveTheme(settings.theme);
  // `system` hands the window back to macOS. Until it has, the media query
  // still reports the old forced appearance; `watchSystemTheme` hears the
  // change that follows and resolves the page again.
  void appWindow
    .setTheme(settings.theme === 'system' ? null : settings.theme)
    .catch((error: unknown) =>
      console.warn('Could not set the window appearance', error),
    );
  root.dataset.accent = settings.accentColor;
  // Read alongside `data-focus`, which App.tsx owns: the look only bites while
  // concentration mode is actually on.
  root.dataset.focusLook = settings.focus.appearance;
  root.lang = settings.locale;
  root.style.setProperty('--nb-editor-size', `${settings.editorFontSize}px`);
  root.style.setProperty('--nb-editor-title-size', `${settings.editorTitleSize}px`);
  root.style.setProperty('--nb-editor-measure', `${settings.editorMeasure}rem`);
  const editorFonts: Record<AppSettings['editorFont'], string> = {
    sans: 'var(--nb-font-sans)',
    avenir: 'var(--nb-font-avenir)',
    serif: 'var(--nb-font-serif)',
    claude: 'var(--nb-font-claude)',
    iowan: 'var(--nb-font-iowan)',
    mono: 'var(--nb-font-mono)',
  };
  root.style.setProperty(
    '--nb-editor-font',
    editorFonts[settings.editorFont] ?? editorFonts.sans,
  );
}

/**
 * Keep `theme: 'system'` honest: macOS switches appearance at sunset, and an
 * app that only read the preference at launch would sit there glowing white
 * all evening. Returns an unsubscribe function.
 */
export function watchSystemTheme(): () => void {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (!media) return () => {};

  const onChange = () => {
    const { settings } = useSettingsStore.getState();
    if (settings.theme === 'system') applySettingsToDom(settings);
  };
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export const useSettingsStore = create<SettingsState>()(
  immer((set, get) => ({
    settings: DEFAULT_SETTINGS,
    loaded: false,

    async load() {
      const stored = await appSettings.load();
      const merged = migrateSettings(stored);
      applySettingsToDom(merged);
      set((state) => {
        state.settings = merged;
        state.loaded = true;
      });
    },

    async update(patch) {
      const merged = { ...get().settings, ...patch };
      if (patch.graph) merged.graph = normalizeGraph(patch.graph);
      if (patch.editorToolbar)
        merged.editorToolbar = normalizeToolbar(patch.editorToolbar);
      applySettingsToDom(merged);
      set((state) => {
        state.settings = merged;
      });
      await appSettings.save(merged);
    },
  })),
);
