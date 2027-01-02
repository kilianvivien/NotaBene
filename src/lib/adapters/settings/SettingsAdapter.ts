import type { TtsEngineId } from '../tts/TtsEngine';
import type { AsrEngineId } from '../asr/AsrEngine';

/**
 * App settings and secrets.
 *
 * Split into two interfaces on purpose. Settings are ordinary JSON that belongs
 * in exports and diagnostics; secrets are API keys that must never reach a
 * backup, an export, or `localStorage` (PRD §8, DiploRevue lesson). Different
 * storage, different lifetime, different blast radius — so, different type.
 */
export type AccentColor = 'orange' | 'blue' | 'purple' | 'pink' | 'green' | 'graphite';

export interface AiProviderSettings {
  /** Only meaningful for providers that need no key. Pasting a key is itself
   * an opt-in; a local runtime has no equivalent gesture, and without one the
   * app would silently resolve to an Ollama that may not be installed instead
   * of saying "connect a provider". */
  enabled?: boolean;
  /** Overrides the catalogue's default; the only field a self-hosted or
   * proxied endpoint needs. `null` means "use the built-in address". */
  baseUrl: string | null;
  /** Model ids the user typed that the catalogue does not list. A baked-in
   * catalogue goes stale between releases; this is how it keeps up. */
  extraModels: string[];
}

export interface SpeechSettings {
  engineId: TtsEngineId;
  /** Voice ids belong to an engine and are never interchangeable. */
  voicesByEngine: Partial<Record<TtsEngineId, string>>;
  /** Exact managed revisions prove that a local selection belongs to this
   * implementation. An older abandoned `voxtral-local` preference has no
   * marker and safely migrates back to system speech. */
  localModelRevisions: Partial<Record<'voxtral-local' | 'kokoro-local', string>>;
  /** Player speed; the hosted API synthesizes at its natural rate. */
  playbackRate: number;
  /** A saved, explicit fallback to system speech. Never resolves to cloud. */
  fallbackToSystem: boolean;
}

/**
 * A typing shortcut: type `trigger`, finish the word, get `expansion`.
 *
 * Both halves are plain text on purpose. An expansion that could carry marks or
 * blocks would be a second authoring surface to build, review and export, and
 * the thing a student actually wants here is "→" for "->" and the full name of
 * a theorem they type forty times a term.
 */
export interface Abbreviation {
  /** Stable across edits so a row keeps its identity while its trigger is
   * being retyped — React keys, and nothing else, depend on this. */
  id: string;
  trigger: string;
  expansion: string;
}

/**
 * Concentration mode's character.
 *
 * These describe the *mode*, not the app: nothing here changes how a note looks
 * while you are browsing the library. The defaults are deliberately the
 * opinionated ones — the mode is itself opt-in, so someone who turns it on is
 * asking for the typewriter, not for the same page with fewer panes.
 */
export interface FocusSettings {
  /** `app` keeps the ordinary reading surface; `typewriter` swaps in warm
   * stock, a narrower measure, looser leading and a block cursor. */
  appearance: 'app' | 'typewriter';
  /** Dim every block but the one holding the cursor. */
  lineFocus: 'off' | 'paragraph';
  /** Pin the caret's line at a fixed height instead of letting it walk down
   * the window. */
  typewriterScrolling: boolean;
  /** Let the title bar and status bar leave until the pointer reaches for
   * them. */
  hideChrome: boolean;
  /** Take the whole screen. The only way macOS will hide the traffic lights
   * it draws over our overlay title bar. */
  fullscreen: boolean;
}

/**
 * How readily completion offers a word. One choice rather than a matrix of
 * thresholds: the student decides how present the feature is, and the app
 * keeps what that means (`src/lib/vocabulary/presence.ts`) coherent.
 */
export type CompletionPresence = 'quiet' | 'balanced' | 'eager';

/** When the Tab keycap is drawn beside a suggestion. `auto` shows it until
 * the gesture has been used a few times, then retires it. */
export type CompletionHint = 'auto' | 'always' | 'never';

/**
 * Word completion from the course's vocabulary.
 *
 * Only knobs a student would reach for — how present it is, and where its
 * words come from. The thresholds behind `presence` are the app's to get
 * right, not a settings matrix to tune.
 */
export interface CompletionSettings {
  enabled: boolean;
  /** Letters typed before a suggestion appears. */
  minPrefix: number;
  presence: CompletionPresence;
  /** Words already in the open note complete at once, before they recur. */
  fromCurrentNote: boolean;
  /** Words accepted with Tab rank higher next time, per course. */
  learn: boolean;
  hint: CompletionHint;
}

export const COMPLETION_MIN_PREFIX = { min: 2, max: 6 } as const;

export interface PodcastSettings {
  mode: 'narrator' | 'dialogue';
  /** Target episode length, in minutes. */
  minutes: number;
}

/** How a lecture is recorded (plan §10.0). The adapter's `RecordingInput`,
 * repeated here so settings never import from an adapter implementation. */
export interface RecordingSettings {
  /** `null` follows the Mac's input device. */
  deviceId: string | null;
  /** ×1–×4, applied before encoding behind a limiter. */
  gain: number;
  autoGain: boolean;
  noiseSuppression: boolean;
  /** Standard (64 kb/s) or Compact (32 kb/s); see `RecordingInput`. */
  quality: 'standard' | 'compact';
  transcription: TranscriptionSettings;
}

/** Turning a recording into text (plan §10.3). */
export interface TranscriptionSettings {
  /** Apple's on-device recogniser by default. A hosted engine is only ever
   * here because the student chose it. */
  engineId: AsrEngineId;
  /** The dialog's starting answer; `auto` listens to the first minute. */
  language: 'auto' | 'fr' | 'en';
  /** Send the course's accepted terms, so its jargon is spelled its way. */
  useCourseVocabulary: boolean;
  /** Live text while recording, on this Mac (1.6). Off until the owner's
   * microphone and battery checks decide otherwise. */
  live: boolean;
}

export const RECORDING_GAIN = { min: 1, max: 4 } as const;

export const AGENT_ENGINES = ['notabene', 'vibe', 'codex', 'antigravity'] as const;
export type AgentEngine = (typeof AGENT_ENGINES)[number];

export const SEARCH_MODELS = ['apple', 'e5', 'mistral'] as const;
export type SearchModel = (typeof SEARCH_MODELS)[number];

export interface AppSettings {
  /** Set only after the starter course has been written successfully. Keeping
   * this in settings means deleting that course later does not resurrect it. */
  onboardingCompleted: boolean;
  /** Folder containing the SQLite library and content-addressed attachments.
   * `null` keeps the original app-data location. Settings, secrets, models and
   * managed backups remain app-local. */
  libraryLocation: string | null;
  locale: 'en' | 'fr';
  theme: 'light' | 'dark' | 'system';
  accentColor: AccentColor;
  editorFont: 'sans' | 'avenir' | 'serif' | 'claude' | 'iowan' | 'mono';
  editorFontSize: number;
  editorTitleSize: number;
  /** Line length, in rem — the reading measure. Kept in rem rather than
   * characters so it stays honest across the six editor fonts, and adjustable
   * because 65–75 characters is a good default, not a law. */
  editorMeasure: number;
  /** Typing shortcuts expanded as the note is written, in match order. */
  abbreviations: Abbreviation[];
  /** How concentration mode behaves and reads. */
  focus: FocusSettings;
  /** Ghost-text completion from the course's vocabulary. */
  completion: CompletionSettings;
  /** Trash retention, in days. Applies to trashed tasks as well as notes. */
  trashRetentionDays: number;
  /**
   * Whether a task's reminder raises a system notification.
   *
   * Delivery is only ever best-effort: nothing sweeps while the app is closed,
   * and a reminder that came due meanwhile arrives at next launch instead. The
   * settings copy says so rather than leaving it to be discovered.
   */
  taskRemindersEnabled: boolean;
  /** How aggressively old per-note versions are thinned. */
  snapshotRetention: 'standard' | 'extended' | 'forever';
  backupSchedule: 'off' | 'daily' | 'weekly';
  /** Where scheduled backups land. `null` means the folder NotaBene manages
   * inside its own app data directory — which is what makes backups work on a
   * fresh install with nothing configured. */
  backupFolder: string | null;
  /** How many archives to keep. Applies **only** to the managed folder: files
   * in a folder the user chose are theirs, and NotaBene never deletes them. */
  backupsToKeep: number;
  lastBackupAt: string | null;
  /** Where the last successful backup landed, so Settings can name it. */
  lastBackupPath: string | null;
  /** Why the last attempt failed, and when. Cleared by the next success —
   * without these, "backups are on" and "backups are working" look identical. */
  lastBackupError: string | null;
  lastBackupErrorAt: string | null;
  /** Set once, when the daily-by-default schedule is applied to a profile that
   * predates it. Distinguishes "never chose" from "chose off". */
  backupDefaultsApplied: boolean;
  /** Last automatic removal of unreachable asset data. */
  lastAssetReclaimedBytes: number;
  lastAssetReclaimedAt: string | null;
  exportPreset: {
    format: 'markdown' | 'html' | 'pdf' | 'docx';
    layout: 'combined' | 'separate';
    includeToc: boolean;
  };
  /** What the merge dialog last did with the notes it consumed. Remembered
   * because merging is a habit — a student who tidies a course's notes once a
   * week wants the same answer every week — but never assumed: the dialog
   * still shows the choice, since this is the field that decides whether a
   * dozen notes go to the trash. */
  mergeSourceFate: 'trash' | 'archive' | 'keep';
  /** Makes the one-request Web control available with Mistral. */
  mistralWebSearch: boolean;
  /**
   * Conventions the in-app agent always sees — "tags are in French", "never
   * archive anything in Thesis" (plan §3.2, item 4). The student's, in
   * settings rather than the library: a convention about how to work is not
   * library content, and a backup carries no place for it. The agent reads it
   * and can never change it.
   */
  agentInstructions: string;
  /** How hard the in-app agent thinks on a model that lets NotaBene choose.
   * `auto` is the per-model level the structured features already use. */
  agentReasoning: 'auto' | 'light' | 'thorough';
  /** When the student sees the agent's plan before it runs: only for larger
   * or riskier tasks (`planNeedsReview`), or for every new task. Follow-ups
   * never wait for review. */
  agentReview: 'large' | 'always';
  /** Who works in Agent mode: NotaBene's agent, or an engine of the student's
   * own (plan §2.1). Neither ever steps in for the other. */
  agentEngine: AgentEngine;
  /** What reads the notes for search by meaning. Rust reads this at launch
   * (`settings.rs`), so the name is part of its contract. Only `mistral` sends
   * anything, and nothing but the student's choice may set it. */
  searchModel: SearchModel;
  /** The model and effort last chosen for each engine. */
  ownAgentPicks: Partial<Record<AgentEngine, { model?: string; effort?: string }>>;
  /** The engines started at least once, so their warning was already shown. */
  ownAgentsStarted: AgentEngine[];
  /** Provider id per AI feature, so synthesis can use a stronger model than
   * spell-fixing without the user re-picking every time. The `default` entry is
   * what every unlisted feature resolves through. */
  aiFeatureModels: Record<string, { providerId: string; model: string }>;
  /** Per-provider configuration that is *not* a secret. Keys live in the
   * Keychain and have no representation here — see the schema note in §1.6. */
  aiProviders: Record<string, AiProviderSettings>;
  graph: GraphSettings;
  /** Speech configuration is shared by read-aloud and podcast playback. */
  speech: SpeechSettings;
  /** Script-specific podcast preferences. */
  podcast: PodcastSettings;
  recording: RecordingSettings;
  /** How an image is resized and re-encoded as it enters a note. */
  imageOptimization: 'off' | 'balanced' | 'small';
  mcpEnabled: boolean;
  mcpPort: number;
  /** Existing pairings migrate to write; newly minted tokens start read-only. */
  mcpScope: 'read' | 'write';
  /** `claude-code` stands for both of Claude's apps. Versions up to 2.0 also
   * named other agents here, which are no longer set up. */
  mcpConfiguredClients: string[];
  /** Look for a new release shortly after launch and every few hours. A
   * manual check (NotaBene ▸ Check for Updates…) works either way. */
  checkForUpdates: boolean;
  /** The menu-bar icon with quick actions. While it is shown, closing the
   * window hides NotaBene there instead of ending it. */
  menuBarIcon: boolean;
  /** A release the student chose to skip: background checks stay quiet about
   * it, a manual check still offers it. */
  skippedUpdateVersion: string | null;
  /** Sort choice per stable view key (`all`, `course:<id>`, …). */
  viewSorts: Record<string, 'updated' | 'created' | 'title' | 'manual' | 'relevance'>;
  recentSearches: string[];
  /** The tools on the note toolbar, in order. The rest are in its "…" menu. */
  editorToolbar: ToolbarToolId[];
}

/** Every tool the note toolbar can show. Each is on the bar or in its "…"
 * menu, never in neither. Pure data so settings can validate it without
 * knowing the editor. */
export const TOOLBAR_TOOL_IDS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'highlight',
  'code',
  'bulletList',
  'orderedList',
  'taskList',
  'quote',
  'callout',
  'math',
  'table',
  'link',
  'date',
  'wikipedia',
  'define',
  'image',
  'drawing',
  'footnote',
  'endnote',
  'documentMap',
] as const;
export type ToolbarToolId = (typeof TOOLBAR_TOOL_IDS)[number];

/** The bar as it shipped before it could be changed; Restore goes back here. */
export const DEFAULT_TOOLBAR: readonly ToolbarToolId[] = [
  'bold',
  'italic',
  'underline',
  'highlight',
  'bulletList',
  'taskList',
];

export interface SettingsAdapter {
  load(): Promise<Partial<AppSettings>>;
  save(settings: AppSettings): Promise<void>;
}

/**
 * Secrets live in the macOS Keychain when available, and otherwise in a
 * `0600` file in the app data dir. Values are addressed by provider id.
 */
export interface SecretsAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** Key names only — never values. Lets Settings show which providers are
   * configured without pulling secrets into the webview. */
  listKeys(): Promise<string[]>;
}

export interface GraphSettings {
  showMentions: boolean;
  /** Open with the on-device "close in meaning" lines drawn. */
  showMeaning: boolean;
  linkedOnly: boolean;
  maxNotes: number;
  excerptChars: number;
  maxSuggestions: number;
  /** Includes reasoning as well as the final answer. */
  maxOutputTokens: number;
}

export const GRAPH_LIMITS = {
  maxNotes: { min: 2, max: 120 },
  excerptChars: { min: 120, max: 2_000 },
  maxSuggestions: { min: 1, max: 24 },
  maxOutputTokens: { min: 8_192, max: 65_536 },
} as const;

export const DEFAULT_SETTINGS: AppSettings = {
  onboardingCompleted: false,
  libraryLocation: null,
  locale: 'en',
  theme: 'system',
  accentColor: 'orange',
  editorFont: 'sans',
  editorFontSize: 16,
  editorTitleSize: 40,
  editorMeasure: 42,
  abbreviations: [],
  focus: {
    appearance: 'typewriter',
    lineFocus: 'paragraph',
    typewriterScrolling: true,
    hideChrome: true,
    fullscreen: false,
  },
  // On: it never changes a word without a keypress, and a student who has
  // never heard of it would not know to look for it in Settings.
  completion: {
    enabled: true,
    minPrefix: 3,
    presence: 'balanced',
    fromCurrentNote: true,
    learn: true,
    hint: 'auto',
  },
  trashRetentionDays: 30,
  taskRemindersEnabled: true,
  snapshotRetention: 'standard',
  // On by default, into NotaBene's own folder. An unprotected library is the
  // default state that costs the most and is hardest to notice.
  backupSchedule: 'daily',
  backupFolder: null,
  backupsToKeep: 10,
  lastBackupAt: null,
  lastBackupPath: null,
  lastBackupError: null,
  lastBackupErrorAt: null,
  backupDefaultsApplied: true,
  lastAssetReclaimedBytes: 0,
  lastAssetReclaimedAt: null,
  exportPreset: {
    format: 'pdf',
    layout: 'combined',
    includeToc: true,
  },
  // Recoverable for the trash retention period, and the merged note contains
  // everything the sources did — so the default tidies up rather than leaving
  // every merge to be cleaned by hand.
  mergeSourceFate: 'trash',
  mistralWebSearch: false,
  agentInstructions: '',
  agentReasoning: 'auto',
  agentReview: 'large',
  agentEngine: 'notabene',
  searchModel: 'apple',
  ownAgentPicks: {},
  ownAgentsStarted: [],
  aiFeatureModels: {},
  aiProviders: {},
  graph: {
    showMentions: false,
    showMeaning: false,
    linkedOnly: false,
    maxNotes: 60,
    excerptChars: 360,
    maxSuggestions: 12,
    maxOutputTokens: 16_384,
  },
  speech: {
    engineId: 'system',
    voicesByEngine: {},
    localModelRevisions: {},
    playbackRate: 1,
    fallbackToSystem: false,
  },
  podcast: { mode: 'narrator', minutes: 6 },
  // ×2: the platform's own level was too quiet for a lecture on the first
  // real recording (2026-09-28). Noise suppression off — it is tuned for a
  // voice a foot away, and takes a distant lecturer for noise.
  recording: {
    deviceId: null,
    gain: 2,
    autoGain: true,
    noiseSuppression: false,
    quality: 'standard',
    transcription: {
      engineId: 'apple-speech',
      language: 'auto',
      useCourseVocabulary: true,
      live: false,
    },
  },
  // On: a pasted phone photo is 5 MB shown at 640 px and carries its GPS
  // position, and a student would never think to look for this switch.
  imageOptimization: 'balanced',
  mcpEnabled: false,
  mcpPort: 22600,
  mcpScope: 'write',
  mcpConfiguredClients: [],
  checkForUpdates: true,
  menuBarIcon: true,
  skippedUpdateVersion: null,
  viewSorts: {},
  recentSearches: [],
  editorToolbar: [...DEFAULT_TOOLBAR],
};
