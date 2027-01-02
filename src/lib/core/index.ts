/**
 * `notabene-core` in the webview (plan §7).
 *
 * The rules in `src-tauri/core` — the document model, document text, search
 * and vocabulary folding, unlinked mentions — are written once in Rust. The
 * app links them natively; this module is the same code compiled to WASM, so
 * the in-memory adapter, the commands and the editor call the one
 * implementation the desktop build's database code uses.
 *
 * The module waits for the WASM at import (top-level await), so anything that
 * imports it can call it synchronously. Nothing outside `src/lib/core/`
 * imports `./wasm/` directly.
 *
 * The bundle in `./wasm/` is generated and committed:
 * `scripts/build-core-wasm.sh` rebuilds it, and `freshness.test.ts` fails when
 * it is older than the Rust source.
 */
import { loadCore } from '@/lib/core/load';
import * as wasm from './wasm/notabene_core.js';

await loadCore();

export const coreVersion = wasm.coreVersion;

export const [noteSearchWeights, taskSearchWeights] = JSON.parse(
  wasm.searchWeights(),
) as [
  readonly [number, number, number, number, number],
  readonly [number, number, number],
];
export const relatedKeyTermsJson = wasm.relatedKeyTerms;
export const relatedExcerptJson = wasm.relatedExcerpt;
export const rankRelatedJson = wasm.rankRelated;
export const pruneRelatedJson = wasm.pruneRelated;
export const maxRelated = wasm.maxRelated();

// Document model -------------------------------------------------------------

export type CoreParse =
  { ok: true; value: unknown } | { ok: false; path: string[]; message: string };

/** `NoteDocSchema.safeParse` in Rust: the contract test's other half. */
export function coreParseNoteDoc(json: string): CoreParse {
  return JSON.parse(wasm.parseNoteDoc(json)) as CoreParse;
}

/** `DocNodeSchema.safeParse` in Rust. */
export function coreParseDocNode(json: string): CoreParse {
  return JSON.parse(wasm.parseDocNode(json)) as CoreParse;
}

// Document text --------------------------------------------------------------

export const flattenDocJson = wasm.flattenDoc;
export const deriveTitleJson = wasm.deriveTitle;
export const docHasFeatureJson = wasm.docHasFeature;

export function docStatsJson(json: string): {
  words: number;
  characters: number;
  readingMinutes: number;
} {
  const [words = 0, characters = 0, readingMinutes = 1] = wasm.docStats(json);
  return { words, characters, readingMinutes };
}

// Folding --------------------------------------------------------------------

export const parseSearchQueryJson = wasm.parseSearchQuery;
export const searchFold = wasm.searchFold;
export const foldKey = wasm.foldKey;
export const normalizeTerm = wasm.normalizeTerm;
export const wordsIn = wasm.wordsIn;
export const wordAtEnd = wasm.wordAtEnd;
export const isLowerCase = wasm.isLowerCase;
export const adaptCase = wasm.adaptCase;
export const isVocabularyWordCharacter = wasm.isVocabularyWordCharacter;

// Mentions -------------------------------------------------------------------

export const mentionKey = wasm.mentionKey;
export const isMentionableTitle = wasm.isMentionableTitle;
export const mentionSnippetAt = wasm.mentionSnippet;

/** `[start, end]` in UTF-16 code units, or `null`. */
export function findMentionRange(text: string, title: string): [number, number] | null {
  const found = wasm.findMention(text, title);
  return found ? [found[0]!, found[1]!] : null;
}

/** Many titles, one pass over each text. Free it with `free()` when done. */
export const MentionIndex = wasm.MentionIndex;
export type MentionIndex = wasm.MentionIndex;

// Markdown -------------------------------------------------------------------

export interface CoreMarkdownOptions {
  wikiLinks?: 'notabene' | 'obsidian';
  resolveWikiLink?(target: string): { title: string; noteId: string | null };
}

/** `markdownToDoc` in Rust, parsed back into a document. */
export function coreMarkdownToDoc(
  markdown: string,
  options: CoreMarkdownOptions = {},
): unknown {
  return JSON.parse(
    wasm.markdownToDoc(
      markdown,
      options.wikiLinks === 'obsidian',
      options.resolveWikiLink ?? undefined,
    ),
  );
}

/** `docToMarkdown` in Rust. */
export function coreDocToMarkdown(doc: unknown): string {
  return wasm.docToMarkdown(JSON.stringify(doc));
}

export interface CoreExportRequest {
  options: {
    format: 'markdown' | 'html' | 'docx';
    layout: 'combined' | 'separate';
    includeToc?: boolean;
    language?: string;
    /** HTML: KaTeX's markup per expression (`renderMathMarkup`). */
    math?: { inline: Record<string, string>; display: Record<string, string> };
    /** Word: the manuscript layout (`ManuscriptExportOptions`). */
    manuscript?: unknown;
    /** Word: when the document was made, as `toISOString` writes it. */
    now?: string;
  };
  notes: unknown[];
  courses: { id: string; name: string }[];
  tags: { id: string; namespace: string | null; name: string }[];
}

/** An asset's file is named by id: the caller copies its own bytes in. */
export type CoreExportFile =
  { path: string; bytes: Uint8Array<ArrayBuffer> } | { path: string; assetId: string };

/** The selection's files before packaging, from the same Rust the desktop
 * app runs natively, and the name the save panel suggests. */
export function coreExportFiles(
  request: CoreExportRequest,
  assets: Record<string, { mime: string; bytes?: Uint8Array }>,
): { name: string; files: CoreExportFile[] } {
  return wasm.exportFiles(JSON.stringify(request), assets) as {
    name: string;
    files: CoreExportFile[];
  };
}

export function coreDeckToAnkiTsv(
  deck: unknown,
  options: { deckPrefix?: string; extraTags?: string[] } = {},
): string {
  return wasm.deckToAnkiTsv(JSON.stringify(deck), JSON.stringify(options));
}

export function coreAnkiFileName(deck: unknown): string {
  return wasm.ankiFileName(JSON.stringify(deck));
}

// Importing ------------------------------------------------------------------

/** `new URL(value).hostname`, or `null` for what does not parse. */
function urlHost(value: string): string | null {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

const localeCompare = (a: string, b: string): number => a.localeCompare(b);

export type CoreFrontmatterValue = string | string[];

export function coreParseFrontmatter(markdown: string): {
  data: Record<string, CoreFrontmatterValue>;
  body: string;
  unsupported: string[];
} {
  return JSON.parse(wasm.parseFrontmatter(markdown));
}

/** `convertMarkdownNote` in Rust, as untrusted JSON: parse it before use. */
export function coreConvertMarkdownNote(
  text: string,
  flavour: 'markdown' | 'obsidian' | 'notion',
  title: string,
  resolvers: {
    attachment(href: string): string | null;
    noteLink(href: string): string | null;
  },
): unknown {
  return JSON.parse(
    wasm.convertMarkdownNote(
      text,
      flavour,
      title,
      resolvers.attachment,
      resolvers.noteLink,
      urlHost,
    ),
  );
}

/** The folder reader over a manifest whose note texts are already in
 * memory, as untrusted JSON. */
export function coreReadFolder(
  flavour: 'markdown' | 'obsidian',
  files: { path: string; createdAt: string | null; modifiedAt: string | null }[],
  texts: Record<string, string>,
): unknown {
  return JSON.parse(
    wasm.readFolder(flavour, JSON.stringify(files), texts, localeCompare, urlHost),
  );
}

/** `planSourceImport` in Rust, as untrusted JSON. */
export function corePlanSourceImport(
  scan: unknown,
  context: unknown,
  newId: () => string,
): unknown {
  return JSON.parse(
    wasm.planSourceImport(
      JSON.stringify(scan),
      JSON.stringify(context),
      newId,
      localeCompare,
    ),
  );
}

// Transcripts ----------------------------------------------------------------

const [pauseMs = 0, targetMs = 0, reviewConfidence = 0] = wasm.transcriptConstants();
export const PARAGRAPH_PAUSE_MS = pauseMs;
export const PARAGRAPH_TARGET_MS = targetMs;
export const REVIEW_CONFIDENCE = reviewConfidence;

/** `stitchWindows` in Rust: JSON across, once per transcription. */
export function coreStitchWindows(windows: unknown[]): unknown[] {
  return JSON.parse(wasm.stitchWindows(JSON.stringify(windows))) as unknown[];
}

export function coreGroupParagraphs(segments: unknown[]): unknown[] {
  return JSON.parse(wasm.groupParagraphs(JSON.stringify(segments))) as unknown[];
}

export function coreTranscriptBlocks(
  paragraphs: unknown[],
  recordingId: string,
): { blocks: unknown[]; passages: number } {
  return JSON.parse(wasm.transcriptBlocks(JSON.stringify(paragraphs), recordingId)) as {
    blocks: unknown[];
    passages: number;
  };
}

// Calendars ------------------------------------------------------------------
//
// The core reads and writes the format; the callers in `src/lib/import/ics.ts`
// and `src/lib/export/ics.ts` turn its wall-clock values into instants (and
// back) with the machine's zone, and parse what comes back through
// `src/lib/schema/calendar.ts`. These return the core's JSON unparsed.

/** `{ ok: true, value: { events, skipped } }` or `{ ok: false, refusal }`. */
export function coreReadIcs(text: string): unknown {
  return JSON.parse(wasm.icsRead(text));
}

/** One iCalendar date or date-time as written, or `null`. */
export function coreIcsDate(value: string, valueParam?: string, tzid?: string): unknown {
  return JSON.parse(wasm.icsDate(value, valueParam, tzid));
}

export function coreIcsDuration(value: string): number | null {
  return wasm.icsDuration(value) ?? null;
}

export const coreIcsUnescape = wasm.icsUnescape;

export function coreMapRrule(rrule: string): unknown {
  return JSON.parse(wasm.icsMapRrule(rrule));
}

/** Each event as a timetable session: `{ meeting }` or `{ skip }`, in order. */
export function coreTimetableSessions(events: unknown[]): unknown {
  return JSON.parse(wasm.icsTimetableSessions(JSON.stringify(events)));
}

export const coreIcsEscape = wasm.icsEscape;
export const coreIcsFoldLine = wasm.icsFoldLine;
export const coreIcsDurationBefore = wasm.icsDurationBefore;

export function coreRecurrenceToRrule(rule: unknown, dueDay: number): string {
  return wasm.icsRecurrenceToRrule(JSON.stringify(rule), dueDay);
}

export function coreTasksToIcs(tasks: unknown[], options: unknown): unknown {
  return JSON.parse(wasm.icsTasks(JSON.stringify(tasks), JSON.stringify(options)));
}

export function coreTimetableToIcs(courses: unknown[], options: unknown): unknown {
  return JSON.parse(wasm.icsTimetable(JSON.stringify(courses), JSON.stringify(options)));
}

export const buildNotesJson = wasm.buildNotes;
export const noteSelectionPlanJson = wasm.noteSelectionPlan;
export const lectureReviewPlanJson = wasm.lectureReviewPlan;
export const noteBatchPlanJson = wasm.noteBatchPlan;
export const journalDecisionJson = wasm.journalDecision;
export const migrateLibraryJson = wasm.migrateLibrary;
export const NoteUndo = wasm.NoteUndo;
export const editorStepsJson = wasm.editorSteps;
export const noteEditPlanJson = wasm.noteEditPlan;
export const taskPlanJson = wasm.taskPlan;
export const nextOccurrenceJson = wasm.nextOccurrence;
export const anchorRecurrenceJson = wasm.anchorRecurrence;
export const shiftReminderIso = wasm.shiftReminder;
export const organizationPlanJson = wasm.organizationPlan;
export const editMeetingJson = wasm.editMeeting;
export const meetsOnJson = wasm.meetsOn;
export const mergeAnnotationsJson = wasm.mergeAnnotations;
export const editTaskLinksJson = wasm.editTaskLinks;
export const meetingsOnJson = wasm.meetingsOn;
export const currentMeetingIndex = wasm.currentMeeting;
export const filingPatchJson = wasm.filingPatch;
export const applyRewriteJson = wasm.applyRewrite;
export const recordPlanJson = wasm.recordPlan;
export const taskBatchPlanJson = wasm.taskBatchPlan;
export const runWatchJson = wasm.runWatch;
export const runRecordJson = wasm.runRecord;
export const runReadsJson = wasm.runReads;
export const PdfBackfill = wasm.PdfBackfill;
export const taskRemindersJson = wasm.taskReminders;

export const agentStep = wasm.agentStep;
export const agentReads = JSON.parse(wasm.agentReads()) as string[];
/** What to do after a refused call, or nothing where its message says it. */
export function agentAdvice(code: string, message: string, details: unknown) {
  return wasm.agentAdvice(code, message, JSON.stringify(details ?? null));
}
export function agentSkill(id: string, context: unknown): string {
  return wasm.agentSkill(id, JSON.stringify(context));
}
export function agentPrompt(kind: string, fields: Record<string, string>): string {
  return wasm.agentPrompt(kind, JSON.stringify(fields));
}

export function agentCandidates(response: unknown, names: readonly string[]): unknown[] {
  return JSON.parse(
    wasm.agentCandidates(JSON.stringify(response), JSON.stringify(names)),
  );
}
export function agentPlanFlags(plan: {
  steps: { expectedTools: string[] }[];
  complexity?: string;
}): number {
  return wasm.agentPlanFlags(
    JSON.stringify(plan.steps.map((step) => step.expectedTools)),
    plan.complexity === 'complex',
  );
}
export function agentSkillSteps(id: string): [string, string[]][] {
  return JSON.parse(wasm.agentSkillSteps(id));
}
