/* tslint:disable */
/* eslint-disable */

/**
 * Many titles, one automaton: the in-memory adapter's graph scans every live
 * note once instead of once per title.
 */
export class MentionIndex {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The positions (in the constructor's list) of every title `text`
     * mentions, once each.
     */
    mentionsIn(text: string): Uint32Array;
    /**
     * Titles in priority order: a duplicate belongs to its first holder.
     */
    constructor(titles: string[]);
}

export class NoteUndo {
    free(): void;
    [Symbol.dispose](): void;
    clear(): void;
    forget(id: string): void;
    constructor();
    record(before: string, after: string, run?: string | null, agent?: boolean | null): void;
    travel(request: string, note: string, now: string): string;
    undoRun(run_id: string, journal: string, held: string, state: string, now: string): string;
}

export class PdfBackfill {
    free(): void;
    [Symbol.dispose](): void;
    advance(rows?: string | null): string;
    constructor();
    request(): boolean;
}

export function adaptCase(term: string, typed: string): string;

export function agentAdvice(code: string, message: string, details: string): string | undefined;

export function agentCandidates(input: string, tools: string): string;

export function agentPlanFlags(steps: string, complex: boolean): number;

export function agentPrompt(kind: string, input: string): string;

export function agentReads(): string;

export function agentSkill(id: string, input: string): string;

export function agentSkillSteps(id: string): string;

export function agentStep(input: string): string;

export function anchorRecurrence(rule: string, due: string | null | undefined, reset: boolean): string;

export function ankiFileName(deck: string): string;

export function applyRewrite(input: string): string;

export function buildNotes(inputs: string, now: string): string;

/**
 * One Markdown file to a source note, as JSON. The resolvers answer with a
 * string or `null`.
 */
export function convertMarkdownNote(text: string, flavour_name: string, title: string, resolve_attachment: Function, resolve_note_link: Function, host: Function): string;

export function coreVersion(): string;

export function currentMeeting(input: string, now: number, lead: number): number | undefined;

export function deckToAnkiTsv(deck: string, options: string): string;

export function deriveTitle(json: string, fallback: string): string;

export function docHasFeature(json: string, feature: string): boolean;

/**
 * `[words, characters, readingMinutes]`.
 */
export function docStats(json: string): Uint32Array;

/**
 * `docToMarkdown` over a document's JSON.
 */
export function docToMarkdown(json: string): string;

export function editMeeting(input: string, weekly?: boolean | null): string;

export function editTaskLinks(input: string, note_id: string, linked: boolean): string;

export function editorSteps(history: NoteUndo, change: string, note: string, journal: boolean, cause: string | null | undefined, now: string): string;

export function exportFiles(request: string, assets: any): any;

export function filingPatch(command: string, metadata: string): string;

/**
 * `[start, end]` in UTF-16 code units, or `undefined`.
 */
export function findMention(text: string, title: string): Uint32Array | undefined;

export function flattenDoc(json: string): string;

export function foldKey(value: string): string;

/**
 * `TranscriptSegment[]` in, `TranscriptParagraph[]` out, as JSON.
 */
export function groupParagraphs(segments: string): string;

/**
 * One date or date-time as written, or `null`.
 */
export function icsDate(value: string, value_param?: string | null, tzid?: string | null): string;

export function icsDuration(value: string): number | undefined;

export function icsDurationBefore(milliseconds: number): string;

export function icsEscape(value: string): string;

export function icsFoldLine(line: string): string;

export function icsMapRrule(rrule: string): string;

/**
 * `{ ok: true, value: { events, skipped } }` or `{ ok: false, refusal }`.
 */
export function icsRead(text: string): string;

export function icsRecurrenceToRrule(rule: string, due_day: number): string;

/**
 * `{ ics, exported, withoutDueDate }`.
 */
export function icsTasks(tasks: string, options: string): string;

/**
 * `{ ics, exported }`.
 */
export function icsTimetable(courses: string, options: string): string;

/**
 * Each event as `{ meeting }` or `{ skip }`, in order.
 */
export function icsTimetableSessions(events: string): string;

export function icsUnescape(value: string): string;

export function isLowerCase(value: string): boolean;

export function isMentionableTitle(title: string): boolean;

/**
 * True when `character` is one code point of a vocabulary word.
 */
export function isVocabularyWordCharacter(character: string): boolean;

export function journalDecision(input: string, discard: boolean, now: string): string;

export function lectureReviewPlan(command: string, notes: string, tasks: string, now: string): string;

/**
 * `markdownToDoc`, as the document's JSON. `resolve`, in the Obsidian
 * dialect, is called with each link's target and returns
 * `{ title, noteId }`; a throw or a malformed answer is an error.
 */
export function markdownToDoc(source: string, obsidian: boolean, resolve?: Function | null): string;

export function maxRelated(): number;

export function meetingsOn(input: string, day: string): string;

export function meetsOn(input: string, day: string): boolean;

export function mentionKey(title: string): string;

/**
 * `start` is a UTF-16 offset, as `findMention` returns it.
 */
export function mentionSnippet(text: string, start: number): string;

export function mergeAnnotations(input: string, now: string, mint: Function): string;

export function migrateLibrary(input: string): string;

export function nextOccurrence(from: string, rule: string, now?: string | null): string;

export function normalizeTerm(value: string): string;

export function noteBatchPlan(command: string, rows: string, now: string): string;

export function noteEditPlan(edit: string, note: string, now: string): string;

export function noteSelectionPlan(command: string, rows: string, now: string): string;

export function organizationPlan(input: string, now: string): string;

/**
 * `DocNodeSchema.safeParse(JSON.parse(json))`, as `parseNoteDoc` reports it.
 */
export function parseDocNode(json: string): string;

/**
 * `parseFrontmatter`, as `{ data, body, unsupported }`.
 */
export function parseFrontmatter(markdown: string): string;

/**
 * `NoteDocSchema.safeParse(JSON.parse(json))`, as JSON:
 * `{ ok: true, value }` or `{ ok: false, path, message }`.
 */
export function parseNoteDoc(json: string): string;

export function parseSearchQuery(input: string): string;

/**
 * `planSourceImport` over the scan's and the library's JSON.
 */
export function planSourceImport(scan: string, context: string, new_id: Function, compare: Function): string;

export function pruneRelated(rows: string, scores: Float64Array | number[]): string;

export function rankRelated(course_id: string | null | undefined, terms: string, candidates: string): string;

/**
 * The folder reader over files already in memory: `files` is the
 * manifest's JSON, `texts` maps each note's path to its text.
 */
export function readFolder(flavour_name: string, files: string, texts: any, compare: Function, host: Function): string;

export function recordPlan(input: string, now: string): string;

export function relatedExcerpt(title: string, json: string): string;

export function relatedKeyTerms(title: string, json: string): string;

export function runReads(journal: string): string;

export function runRecord(journal: string, tool: string, before: string, after: string, made: string): string;

export function runWatch(tool: string, args: string): string;

export function searchFold(value: string): string;

export function searchWeights(): string;

export function shiftReminder(at: string | null | undefined, old: string | null | undefined, due: string): string | undefined;

/**
 * `WindowTranscript[]` in, `TranscriptSegment[]` out, as JSON.
 */
export function stitchWindows(windows: string): string;

export function taskBatchPlan(command: string, tasks: string, now: string): string;

export function taskPlan(command: string, tasks: string, now: string): string;

export function taskReminders(input: string, now: string, claim: boolean): string;

/**
 * `TranscriptParagraph[]` in, `{ blocks, passages }` out, as JSON.
 */
export function transcriptBlocks(paragraphs: string, recording_id: string): string;

/**
 * `[PARAGRAPH_PAUSE_MS, PARAGRAPH_TARGET_MS, REVIEW_CONFIDENCE]`.
 */
export function transcriptConstants(): Float64Array;

export function wordAtEnd(text: string): string;

export function wordsIn(text: string): string[];

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_mentionindex_free: (a: number, b: number) => void;
    readonly __wbg_noteundo_free: (a: number, b: number) => void;
    readonly __wbg_pdfbackfill_free: (a: number, b: number) => void;
    readonly adaptCase: (a: number, b: number, c: number, d: number) => [number, number];
    readonly agentAdvice: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly agentCandidates: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly agentPlanFlags: (a: number, b: number, c: number) => [number, number, number];
    readonly agentPrompt: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly agentReads: () => [number, number];
    readonly agentSkill: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly agentSkillSteps: (a: number, b: number) => [number, number, number, number];
    readonly agentStep: (a: number, b: number) => [number, number, number, number];
    readonly anchorRecurrence: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly ankiFileName: (a: number, b: number) => [number, number, number, number];
    readonly applyRewrite: (a: number, b: number) => [number, number, number, number];
    readonly buildNotes: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly convertMarkdownNote: (a: number, b: number, c: number, d: number, e: number, f: number, g: any, h: any, i: any) => [number, number, number, number];
    readonly coreVersion: () => [number, number];
    readonly currentMeeting: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly deckToAnkiTsv: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly deriveTitle: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly docHasFeature: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly docStats: (a: number, b: number) => [number, number, number, number];
    readonly docToMarkdown: (a: number, b: number) => [number, number, number, number];
    readonly editMeeting: (a: number, b: number, c: number) => [number, number, number, number];
    readonly editTaskLinks: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly editorSteps: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly exportFiles: (a: number, b: number, c: any) => [number, number, number];
    readonly filingPatch: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly findMention: (a: number, b: number, c: number, d: number) => [number, number];
    readonly flattenDoc: (a: number, b: number) => [number, number, number, number];
    readonly foldKey: (a: number, b: number) => [number, number];
    readonly groupParagraphs: (a: number, b: number) => [number, number, number, number];
    readonly icsDate: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly icsDuration: (a: number, b: number) => [number, number];
    readonly icsDurationBefore: (a: number) => [number, number];
    readonly icsEscape: (a: number, b: number) => [number, number];
    readonly icsFoldLine: (a: number, b: number) => [number, number];
    readonly icsMapRrule: (a: number, b: number) => [number, number];
    readonly icsRead: (a: number, b: number) => [number, number];
    readonly icsRecurrenceToRrule: (a: number, b: number, c: number) => [number, number, number, number];
    readonly icsTasks: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly icsTimetable: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly icsTimetableSessions: (a: number, b: number) => [number, number, number, number];
    readonly icsUnescape: (a: number, b: number) => [number, number];
    readonly isLowerCase: (a: number, b: number) => number;
    readonly isMentionableTitle: (a: number, b: number) => number;
    readonly isVocabularyWordCharacter: (a: number, b: number) => number;
    readonly journalDecision: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly lectureReviewPlan: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly markdownToDoc: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly maxRelated: () => number;
    readonly meetingsOn: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly meetsOn: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly mentionKey: (a: number, b: number) => [number, number];
    readonly mentionSnippet: (a: number, b: number, c: number) => [number, number];
    readonly mentionindex_mentionsIn: (a: number, b: number, c: number) => [number, number];
    readonly mentionindex_new: (a: number, b: number) => number;
    readonly mergeAnnotations: (a: number, b: number, c: number, d: number, e: any) => [number, number, number, number];
    readonly migrateLibrary: (a: number, b: number) => [number, number, number, number];
    readonly nextOccurrence: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly normalizeTerm: (a: number, b: number) => [number, number];
    readonly noteBatchPlan: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly noteEditPlan: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly noteSelectionPlan: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly noteundo_clear: (a: number) => void;
    readonly noteundo_forget: (a: number, b: number, c: number) => void;
    readonly noteundo_new: () => number;
    readonly noteundo_record: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly noteundo_travel: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly noteundo_undoRun: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly organizationPlan: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly parseDocNode: (a: number, b: number) => [number, number];
    readonly parseFrontmatter: (a: number, b: number) => [number, number, number, number];
    readonly parseNoteDoc: (a: number, b: number) => [number, number];
    readonly parseSearchQuery: (a: number, b: number) => [number, number];
    readonly pdfbackfill_advance: (a: number, b: number, c: number) => [number, number, number, number];
    readonly pdfbackfill_new: () => number;
    readonly pdfbackfill_request: (a: number) => number;
    readonly planSourceImport: (a: number, b: number, c: number, d: number, e: any, f: any) => [number, number, number, number];
    readonly pruneRelated: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly rankRelated: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly readFolder: (a: number, b: number, c: number, d: number, e: any, f: any, g: any) => [number, number, number, number];
    readonly recordPlan: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly relatedExcerpt: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly relatedKeyTerms: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly runReads: (a: number, b: number) => [number, number, number, number];
    readonly runRecord: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly runWatch: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly searchFold: (a: number, b: number) => [number, number];
    readonly searchWeights: () => [number, number, number, number];
    readonly shiftReminder: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly stitchWindows: (a: number, b: number) => [number, number, number, number];
    readonly taskBatchPlan: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly taskPlan: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly taskReminders: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly transcriptBlocks: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly transcriptConstants: () => [number, number];
    readonly wordAtEnd: (a: number, b: number) => [number, number];
    readonly wordsIn: (a: number, b: number) => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
