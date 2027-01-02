/**
 * Active adapter implementations.
 *
 * The rest of the app imports these interface-typed singletons and nothing
 * else from `adapters/`. That is the whole trick behind the web-ready core: a
 * future browser build changes this file and only this file (PRD §7.2).
 *
 * House rule, enforced by review: no file outside `src/lib/adapters/` may
 * import `@tauri-apps/*`.
 */
import { memoryLibraryAdapter } from './library/memoryLibraryAdapter';
import { tauriLibraryAdapter } from './library/tauriLibraryAdapter';
import { memoryAssetAdapter } from './assets/memoryAssetAdapter';
import { tauriAssetAdapter } from './assets/tauriAssetAdapter';
import {
  memorySecretsAdapter,
  memorySettingsAdapter,
} from './settings/memorySettingsAdapter';
import {
  tauriSecretsAdapter,
  tauriSettingsAdapter,
} from './settings/tauriSettingsAdapter';
import { browserDialogAdapter } from './dialog/browserDialogAdapter';
import { tauriDialogAdapter } from './dialog/tauriDialogAdapter';
import { browserExportAdapter } from './export/browserExportAdapter';
import { tauriExportAdapter } from './export/tauriExportAdapter';
import { tauriMenuAdapter, unavailableMenuAdapter } from './menu/tauriMenuAdapter';
import { fetchAiTransport } from './ai/fetchAiTransport';
import { tauriAiTransport } from './ai/tauriAiTransport';
import { systemTtsEngine, unavailableTtsEngine } from './tts/systemTtsEngine';
import { createMistralTtsEngine } from './tts/mistralTtsEngine';
import { createGeminiTtsEngine } from './tts/geminiTtsEngine';
import { createTtsEngineRegistry } from './tts/ttsEngineRegistry';
import { createLocalTtsEngine, unavailableLocalTtsEngine } from './tts/localTtsEngines';
import { tauriMcpAdapter, unavailableMcpAdapter } from './mcp/tauriMcpAdapter';
import { tauriAcpAdapter, unavailableAcpAdapter } from './acp/tauriAcpAdapter';
import { tauriWebAdapter, unavailableWebAdapter } from './web/tauriWebAdapter';
import {
  tauriNotificationAdapter,
  unavailableNotificationAdapter,
} from './notification/tauriNotificationAdapter';
import { browserExternalLinkAdapter } from './external/browserExternalLinkAdapter';
import { tauriExternalLinkAdapter } from './external/tauriExternalLinkAdapter';
import { browserWindowAdapter } from './window/browserWindowAdapter';
import { tauriWindowAdapter } from './window/tauriWindowAdapter';
import {
  tauriStorageAdapter,
  unavailableStorageAdapter,
} from './storage/tauriStorageAdapter';
import {
  tauriSearchModelAdapter,
  type SearchModelAdapter,
} from './searchModel/searchModelAdapter';
import { tauriOcrAdapter } from './ocr/tauriOcrAdapter';
import { unavailableOcrAdapter } from './ocr/memoryOcrAdapter';
import { tauriAppleFmAdapter } from './appleFm/tauriAppleFmAdapter';
import { unavailableAppleFmAdapter } from './appleFm/unavailableAppleFmAdapter';
import { tauriDocumentImportAdapter } from './documentImport/tauriDocumentImportAdapter';
import { memoryDocumentImportAdapter } from './documentImport/memoryDocumentImportAdapter';
import { tauriFolderImportAdapter } from './folderImport/tauriFolderImportAdapter';
import { memoryFolderImportAdapter } from './folderImport/memoryFolderImportAdapter';
import { tauriNotionArchiveAdapter } from './notionArchive/tauriNotionArchiveAdapter';
import { createMemoryNotionArchiveAdapter } from './notionArchive/memoryNotionArchiveAdapter';
import { tauriRecorderAdapter } from './recorder/tauriRecorderAdapter';
import { unavailableRecorderAdapter } from './recorder/unavailableRecorderAdapter';
import { tauriAsrAdapter } from './asr/tauriAsrAdapter';
import { unavailableAsrAdapter } from './asr/unavailableAsrAdapter';
import { createAppleAsrEngine } from './asr/appleAsrEngine';
import { createMistralAsrEngine } from './asr/mistralAsrEngine';
import { createAsrEngineRegistry } from './asr/asrEngineRegistry';
import { tauriDictationAdapter } from './asr/tauriDictationAdapter';
import type { DictationAdapter } from './asr/DictationAdapter';
import { tauriLiveTranscriptAdapter } from './asr/tauriLiveTranscriptAdapter';
import {
  unavailableLiveTranscriptAdapter,
  type LiveTranscriptAdapter,
} from './asr/LiveTranscriptAdapter';
import {
  tauriUpdaterAdapter,
  unavailableUpdaterAdapter,
} from './updater/tauriUpdaterAdapter';
import type { UpdaterAdapter } from './updater/UpdaterAdapter';
import { isTauri } from '@/lib/platform/runtime';
import {
  browserAppLifecycleAdapter,
  tauriAppLifecycleAdapter,
} from './lifecycle/tauriAppLifecycleAdapter';

import type { LibraryAdapter } from './library/LibraryAdapter';
import type { AssetAdapter } from './assets/AssetAdapter';
import type { SecretsAdapter, SettingsAdapter } from './settings/SettingsAdapter';
import type { DialogAdapter } from './dialog/DialogAdapter';
import type { ExportAdapter } from './export/ExportAdapter';
import type { MenuAdapter } from './menu/MenuAdapter';
import type { AiTransport } from './ai/AiTransport';
import type { McpAdapter } from './mcp/McpAdapter';
import type { AcpAdapter } from './acp/AcpAdapter';
import type { NotificationAdapter } from './notification/NotificationAdapter';
import type { WebAdapter } from './web/WebAdapter';
import type { ExternalLinkAdapter } from './external/ExternalLinkAdapter';
import type { WindowAdapter } from './window/WindowAdapter';
import type { StorageAdapter } from './storage/StorageAdapter';
import type { DocumentImportAdapter } from './documentImport/DocumentImportAdapter';
import type { FolderImportAdapter } from './folderImport/FolderImportAdapter';
export type {
  NotionArchive,
  NotionArchiveAdapter,
  NotionPage,
} from './notionArchive/NotionArchiveAdapter';
export { createMemoryNotionArchiveAdapter } from './notionArchive/memoryNotionArchiveAdapter';
import type { NotionArchiveAdapter } from './notionArchive/NotionArchiveAdapter';
import type { OcrAdapter } from './ocr/OcrAdapter';
import type { AppLifecycleAdapter } from './lifecycle/AppLifecycleAdapter';
import type { AppleFmAdapter } from './appleFm/AppleFmAdapter';
import type { RecorderAdapter } from './recorder/RecorderAdapter';
import type { AsrAdapter } from './asr/AsrAdapter';
import { createAlbertAsrEngine } from './asr/albertAsrEngine';

export const library: LibraryAdapter = isTauri
  ? tauriLibraryAdapter
  : memoryLibraryAdapter;
export const assets: AssetAdapter = isTauri ? tauriAssetAdapter : memoryAssetAdapter;
export const appSettings: SettingsAdapter = isTauri
  ? tauriSettingsAdapter
  : memorySettingsAdapter;
export const secrets: SecretsAdapter = isTauri
  ? tauriSecretsAdapter
  : memorySecretsAdapter;
export const dialog: DialogAdapter = isTauri ? tauriDialogAdapter : browserDialogAdapter;
export const exporter: ExportAdapter = isTauri
  ? tauriExportAdapter
  : browserExportAdapter;
export const mcp: McpAdapter = isTauri ? tauriMcpAdapter : unavailableMcpAdapter;
export const acp: AcpAdapter = isTauri ? tauriAcpAdapter : unavailableAcpAdapter;
export const web: WebAdapter = isTauri ? tauriWebAdapter : unavailableWebAdapter;
export const notifications: NotificationAdapter = isTauri
  ? tauriNotificationAdapter
  : unavailableNotificationAdapter;
export const appMenu: MenuAdapter = isTauri ? tauriMenuAdapter : unavailableMenuAdapter;
export const externalLinks: ExternalLinkAdapter = isTauri
  ? tauriExternalLinkAdapter
  : browserExternalLinkAdapter;
export const appWindow: WindowAdapter = isTauri
  ? tauriWindowAdapter
  : browserWindowAdapter;
export const storage: StorageAdapter = isTauri
  ? tauriStorageAdapter
  : unavailableStorageAdapter;
export const documentImporter: DocumentImportAdapter = isTauri
  ? tauriDocumentImportAdapter
  : memoryDocumentImportAdapter;
export const folderImporter: FolderImportAdapter = isTauri
  ? tauriFolderImportAdapter
  : memoryFolderImportAdapter;
export const notionArchive: NotionArchiveAdapter = isTauri
  ? tauriNotionArchiveAdapter
  : createMemoryNotionArchiveAdapter((path) => dialog.readFile(path));
/** `null` in a browser, which has no search by meaning to choose for. */
export const searchModels: SearchModelAdapter | null = isTauri
  ? tauriSearchModelAdapter
  : null;
export const ocr: OcrAdapter = isTauri ? tauriOcrAdapter : unavailableOcrAdapter;
export const appleFm: AppleFmAdapter = isTauri
  ? tauriAppleFmAdapter
  : unavailableAppleFmAdapter;
export const recorder: RecorderAdapter = isTauri
  ? tauriRecorderAdapter
  : unavailableRecorderAdapter;
export const appUpdater: UpdaterAdapter = isTauri
  ? tauriUpdaterAdapter
  : unavailableUpdaterAdapter;
export const appLifecycle: AppLifecycleAdapter = isTauri
  ? tauriAppLifecycleAdapter
  : browserAppLifecycleAdapter;
// Desktop AI leaves through Rust so that a self-hosted or otherwise unusual
// base URL does not require widening `connect-src` for the whole webview; the
// browser build has no such escape hatch and uses `fetch` (plan §E risk 2).
export const aiTransport: AiTransport = isTauri ? tauriAiTransport : fetchAiTransport;
const activeSystemTtsEngine = isTauri ? systemTtsEngine : unavailableTtsEngine;
const voxtralTtsEngine = isTauri
  ? createLocalTtsEngine('voxtral-local')
  : unavailableLocalTtsEngine('voxtral-local');
const kokoroTtsEngine = isTauri
  ? createLocalTtsEngine('kokoro-local')
  : unavailableLocalTtsEngine('kokoro-local');
const mistralTtsEngine = createMistralTtsEngine(aiTransport, secrets);
const geminiTtsEngine = createGeminiTtsEngine(aiTransport, secrets);
export const ttsRegistry = createTtsEngineRegistry(
  activeSystemTtsEngine,
  voxtralTtsEngine,
  kokoroTtsEngine,
  mistralTtsEngine,
  geminiTtsEngine,
);
export const asr: AsrAdapter = isTauri ? tauriAsrAdapter : unavailableAsrAdapter;
/** Live text while recording (1.6, off by default). On-device only. */
export const liveTranscriber: LiveTranscriptAdapter = isTauri
  ? tauriLiveTranscriptAdapter
  : unavailableLiveTranscriptAdapter;
export const dictation: DictationAdapter = isTauri
  ? tauriDictationAdapter
  : {
      supported: () => false,
      async start() {
        throw new Error('DICTATION_UNSUPPORTED');
      },
    };
export const asrRegistry = createAsrEngineRegistry(
  createAppleAsrEngine(asr),
  createMistralAsrEngine(aiTransport, secrets),
  createAlbertAsrEngine(aiTransport, secrets),
);

export type {
  Correction,
  ImportedNoteRef,
  LibraryAdapter,
  NoteMatch,
  NoteQuery,
  NoteSearchTerm,
  NoteText,
  NoteTextExpression,
  NoteTitle,
  SnapshotRetentionPolicy,
  TaskQuery,
} from './library/LibraryAdapter';
export type { AssetAdapter } from './assets/AssetAdapter';
export type {
  NotificationAdapter,
  SystemNotification,
} from './notification/NotificationAdapter';
export type { FetchedPage, WebAdapter } from './web/WebAdapter';
export type {
  Abbreviation,
  AccentColor,
  AgentEngine,
  SearchModel,
  AiProviderSettings,
  AppSettings,
  CompletionHint,
  CompletionPresence,
  CompletionSettings,
  FocusSettings,
  GraphSettings,
  PodcastSettings,
  RecordingSettings,
  SpeechSettings,
  SecretsAdapter,
  TranscriptionSettings,
  SettingsAdapter,
  ToolbarToolId,
} from './settings/SettingsAdapter';
export {
  AGENT_ENGINES,
  SEARCH_MODELS,
  COMPLETION_MIN_PREFIX,
  DEFAULT_SETTINGS,
  DEFAULT_TOOLBAR,
  TOOLBAR_TOOL_IDS,
  GRAPH_LIMITS,
  RECORDING_GAIN,
} from './settings/SettingsAdapter';
export {
  LOCAL_MODEL_REVISIONS,
  localTtsModels,
  type LocalModelStatus,
  type ManagedLocalEngineId,
} from './tts/localTtsEngines';
export type { DialogAdapter, FileFilter } from './dialog/DialogAdapter';
export type {
  ExportAdapter,
  ExportFile,
  ExportFormat,
  ExportRequest,
  ExportResult,
  NoteExportFormat,
  PreparedNoteExport,
} from './export/ExportAdapter';
export type { MenuAdapter, MenuNode, MenuRole } from './menu/MenuAdapter';
export type { AiAudioBody, AiRequest, AiResponse, AiTransport } from './ai/AiTransport';
export type { AsrAdapter, AsrPrepareRequest } from './asr/AsrAdapter';
export type {
  AsrEngine,
  AsrEngineCapabilities,
  AsrEngineId,
  AsrEngineRegistry,
  AsrEngineState,
  AsrEngineSummary,
  AsrJob,
  AsrLanguage,
  AsrWindow,
  AsrWindowOptions,
  AsrWindowResult,
} from './asr/AsrEngine';
export { APPLE_LOCALES } from './asr/appleAsrEngine';
export type { ExternalLinkAdapter } from './external/ExternalLinkAdapter';
export type { WindowAdapter } from './window/WindowAdapter';
export type {
  BackupFile,
  BackupJob,
  BackupProgress,
  IntegrityReport,
  LibraryAccessStatus,
  LibraryLockOwner,
  StorageAdapter,
  StorageCounts,
  StorageSizes,
  StorageSummary,
} from './storage/StorageAdapter';
export type { AppLifecycleAdapter } from './lifecycle/AppLifecycleAdapter';
export type {
  AvailableUpdate,
  UpdateDownloadProgress,
  UpdaterAdapter,
  UpdaterUnavailableReason,
} from './updater/UpdaterAdapter';
export { UpdaterUnavailableError } from './updater/UpdaterAdapter';
export type {
  TtsAudioEncoding,
  TtsEngine,
  TtsEngineCapabilities,
  TtsEngineId,
  TtsEngineRegistry,
  TtsEngineState,
  TtsEngineSummary,
  TtsRequest,
  TtsSegmentResult,
  TtsVoice,
} from './tts/TtsEngine';
export type {
  ClaudeApps,
  McpAdapter,
  McpBridgeRequest,
  McpStatus,
} from './mcp/McpAdapter';
export type {
  DocumentImportAdapter,
  OcrPageText,
} from './documentImport/DocumentImportAdapter';
export type {
  FolderEntry,
  FolderImportAdapter,
  FolderManifest,
  FolderSkip,
} from './folderImport/FolderImportAdapter';
export type {
  SearchModelAdapter,
  SearchModelStatus,
} from './searchModel/searchModelAdapter';
export type { OcrAdapter } from './ocr/OcrAdapter';
export type {
  AppleFmAdapter,
  AppleFmModelState,
  AppleFmPreflight,
  AppleFmStatus,
} from './appleFm/AppleFmAdapter';
export type {
  AudioInputDevice,
  InterruptedRecording,
  RecordingHealth,
  RecordingInput,
  RecorderAdapter,
  RecorderSession,
  RecorderUnavailableReason,
} from './recorder/RecorderAdapter';
export { RecorderUnavailableError } from './recorder/RecorderAdapter';
