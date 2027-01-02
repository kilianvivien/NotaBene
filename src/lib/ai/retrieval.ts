/**
 * Choosing which notes answer a question.
 *
 * Pure: no adapter, no I/O. `src/lib/ai/*` never reaches for the library —
 * `ask.ts` is handed its sources and the command layer fetches them — and
 * keeping that true is what makes ranking and packing testable without a store.
 * The I/O half lives in `src/lib/commands/retrievalCommands.ts`.
 *
 * Two rules shape everything here:
 *
 * 1. **The anchor is never displaced.** The note the student has open goes in
 *    first and whole, whatever the ranking says. That is what keeps the
 *    single-note guarantee (`ask.ts`) intact inside every wider scope.
 * 2. **Whole notes, until they will not fit.** A note is chunked only when it
 *    cannot be sent entire, and then the window is centred on its best-matching
 *    heading section rather than sliced off the front — losing the explanation
 *    around the paragraph the student asked about is the failure chunking is
 *    prone to.
 */
import { DEFAULT_OUTPUT_TOKENS } from './budgets';
import { docToMarkdown } from '@/editor/markdown';
import type { DocNode, NoteDoc } from '@/lib/schema';
import { fold } from '@/lib/search/fold';
import { MARK_TOKENS } from './citations';
import { estimateTokens, MAX_INPUT_TOKENS } from './client';
import type { ProviderDefinition } from './providers';

/** How wide a question is allowed to look. */
/**
 * `linked` is the open note and the notes a wiki link joins it to, in either
 * direction — the neighbourhood the graph view draws. No search runs for it:
 * the student chose those notes themselves, one link at a time.
 */
export type AskScope = 'note' | 'linked' | 'course' | 'library';

/** A candidate with the combined score that decided its place. */
export type FusedCandidate = Candidate & {
  /** Roughly 0–1: the weights below sum to one. Comparable within one
   * retrieval, meaningless between two. */
  fused: number;
  /** Normalised text contribution before its weight is applied. */
  normalizedTextScore: number;
  /** Recency contribution before its weight is applied. */
  recencyScore: number;
};

/** A note that might answer, before its document has been fetched. */
export interface Candidate {
  noteId: string;
  title: string;
  courseId: string | null;
  updatedAt: string;
  /** Raw relevance from the ranked search; 0 for link-only candidates. */
  score: number;
  /** Wiki-linked to the anchor, in either direction. */
  linked: boolean;
  /**
   * A local meaning match that the text search missed: 1 for the reader's
   * best, falling with its rank. The reader returns a rank, not a cosine — the
   * EN and FR models' cosines are not comparable — so the rank is what fuses.
   */
  meaning?: number;
  /** The matched passage's first top-level block, one-based; 0 for the whole
   * note. Centres a window on a transcript moment rather than on keywords the
   * passage may not share. */
  semanticBlock?: number;
  proseBlock?: number;
}

export interface LectureMoment {
  anchor?: { recordingId: string; offsetMs: number };
  time: string;
  page?: number;
}

export interface RetrievedSource {
  moment?: LectureMoment;
  noteId: string;
  title: string;
  courseId: string | null;
  doc: NoteDoc;
  reason: 'anchor' | 'search' | 'meaning' | 'link' | 'recent';
  /** Set when the note did not fit whole and a block window was taken. */
  truncated: boolean;
  /**
   * Raw relevance, carried for the development-only score readout in the panel.
   * Meaningless across queries, and deliberately not shown to students — it is
   * here so that "retrieval missed" can be told apart from "retrieval ranked it
   * just below the cut", which is the one question tuning depends on.
   */
  score: number;
  /** Stable, provider-independent explanation of why this source was packed. */
  trace: RetrievalSourceTrace;
}

export interface RetrievalSourceTrace {
  matchedKeywords: string[];
  rawTextScore: number;
  normalizedTextScore: number;
  /** The meaning-match contribution before its weight; 0 for text hits. */
  meaningScore: number;
  linked: boolean;
  recencyScore: number;
  fusedScore: number;
  /** The semantic section selected when the whole note did not fit. */
  section: {
    heading: string | null;
    startBlock: number;
    endBlock: number;
  } | null;
}

export interface RetrievalTrace {
  scope: AskScope;
  keywords: string[];
  sourceBudgetTokens: number;
  candidatesConsidered: number;
  sourcesSelected: number;
}

export interface RetrievalResult {
  sources: RetrievedSource[];
  keywords: string[];
  /** Candidates that lost the budget race — powers the "+N more" hint. */
  droppedCount: number;
  trace: RetrievalTrace;
}

export interface AnchorNote {
  noteId: string;
  title: string;
  courseId: string | null;
  doc: NoteDoc;
}

/**
 * Deliberately far below `MAX_INPUT_TOKENS`, which is a refusal ceiling rather
 * than a budget. Every wide-scope turn bills the whole packed context against
 * the student's own key, and a model answers a focused 32k prompt better than a
 * 150k one. In practice `MAX_SOURCES` binds first: class notes run a couple of
 * thousand tokens each.
 */
export const ASK_SOURCE_BUDGET_TOKENS = 32_000;

/** Room kept for the answer rather than letting retrieval consume the entire
 * context window before the model writes its first token. */
export const ASK_RESPONSE_BUDGET_TOKENS = DEFAULT_OUTPUT_TOKENS;

export const MAX_SOURCES = 12;

/** Below this a source contributes noise rather than context. */
const MIN_SOURCE_TOKENS = 600;

/** Room for the system prompt's own scaffolding around the notes. */
const PROMPT_OVERHEAD_TOKENS = 1_500;

/** What a document costs once each of its blocks carries a number. */
function docTokens(doc: NoteDoc, charsPerToken?: number): number {
  return (
    estimateTokens(docToMarkdown(doc), charsPerToken) + MARK_TOKENS * doc.content.length
  );
}

const W_TEXT = 0.75;
/**
 * A meaning match stands in for the text signal at this share of it, so the
 * best one ranks with a middling text hit rather than above the best. Measured
 * on the development half (2027-01-02): nothing changes between 0.4 and 1.
 * Above 1 rephrased questions gain and questions in the note's own words lose
 * their first place, which is the worse trade.
 */
const MEANING_SHARE = 0.6;
const W_LINK = 0.15;
const W_RECENCY = 0.1;

/** Days after which a note's recency contribution has halved. */
const RECENCY_HALF_LIFE_DAYS = 90;

/**
 * How many tokens the sources may take, given what else is going in the prompt.
 * A long conversation shrinks the context rather than pushing the request over
 * the limit and failing outright.
 */
export function sourceBudget(
  historyAndQuestion: string,
  provider?: Pick<ProviderDefinition, 'contextTokens' | 'charsPerToken'>,
): number {
  const spoken = estimateTokens(historyAndQuestion, provider?.charsPerToken);
  const inputCeiling = Math.min(MAX_INPUT_TOKENS, provider?.contextTokens ?? Infinity);
  // Small on-device windows need room for sources as well as the answer.
  const responseBudget = Math.min(ASK_RESPONSE_BUDGET_TOKENS, inputCeiling / 4);
  return Math.max(
    0,
    Math.min(
      ASK_SOURCE_BUDGET_TOKENS,
      inputCeiling - spoken - PROMPT_OVERHEAD_TOKENS - responseBudget,
    ),
  );
}

/**
 * Order candidates by relevance, links and recency together.
 *
 * Text score is min-max normalised across the set first: bm25 values only mean
 * something relative to the other results of the same query, so mixing raw ones
 * with the other two signals would let one query's scale drown them out.
 *
 * The anchor is removed rather than ranked — it is not competing.
 */
export function fuseCandidates(
  candidates: Candidate[],
  anchorNoteId: string,
  now: Date = new Date(),
): FusedCandidate[] {
  const ranked = candidates.filter((candidate) => candidate.noteId !== anchorNoteId);
  if (!ranked.length) return [];

  // A note found only by meaning has no text score at all, not a score of
  // zero: letting its 0 into the min-max would rescale every text hit against
  // the link and recency signals the moment a meaning match arrived.
  const meaningOnly = (candidate: Candidate) =>
    candidate.score <= 0 && (candidate.meaning ?? 0) > 0;
  const scores = ranked
    .filter((candidate) => !meaningOnly(candidate))
    .map((candidate) => candidate.score);
  const lowest = scores.length ? Math.min(...scores) : 0;
  const highest = scores.length ? Math.max(...scores) : 0;
  const spread = highest - lowest;

  return [...ranked]
    .map((candidate) => {
      const normalizedTextScore = meaningOnly(candidate)
        ? 0
        : spread > 0
          ? (candidate.score - lowest) / spread
          : candidate.score > 0
            ? 1
            : 0;
      const recencyScore = recencyWeight(candidate.updatedAt, now);
      const textSignal = Math.max(
        normalizedTextScore,
        MEANING_SHARE * (candidate.meaning ?? 0),
      );
      return {
        candidate,
        normalizedTextScore,
        recencyScore,
        fused:
          W_TEXT * textSignal +
          W_LINK * (candidate.linked ? 1 : 0) +
          W_RECENCY * recencyScore,
      };
    })
    .sort((a, b) =>
      b.fused === a.fused
        ? b.candidate.updatedAt.localeCompare(a.candidate.updatedAt)
        : b.fused - a.fused,
    )
    .map((entry) => ({
      ...entry.candidate,
      fused: entry.fused,
      normalizedTextScore: entry.normalizedTextScore,
      recencyScore: entry.recencyScore,
    }));
}

function recencyWeight(updatedAt: string, now: Date): number {
  const then = Date.parse(updatedAt);
  if (Number.isNaN(then)) return 0;
  const days = Math.max(0, (now.getTime() - then) / 86_400_000);
  return Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS);
}

/**
 * Fill the prompt's source list, anchor first, under a token budget.
 *
 * `ranked` is expected in fused order and to exclude the anchor.
 */
export function packSources(
  anchor: AnchorNote,
  ranked: {
    candidate: Candidate &
      Partial<Pick<FusedCandidate, 'fused' | 'normalizedTextScore' | 'recencyScore'>>;
    doc: NoteDoc;
    moment?: LectureMoment;
    reason?: RetrievedSource['reason'];
  }[],
  keywords: string[],
  budgetTokens: number,
  charsPerToken?: number,
): { sources: RetrievedSource[]; droppedCount: number } {
  const sources: RetrievedSource[] = [
    {
      noteId: anchor.noteId,
      title: anchor.title,
      courseId: anchor.courseId,
      doc: anchor.doc,
      reason: 'anchor',
      truncated: false,
      // Top of the fused range: the anchor is included by rule, not by rank.
      score: 1,
      trace: {
        matchedKeywords: matchingKeywords(anchor.title, anchor.doc, keywords),
        rawTextScore: 0,
        normalizedTextScore: 0,
        meaningScore: 0,
        linked: false,
        recencyScore: 0,
        fusedScore: 1,
        section: null,
      },
    },
  ];

  // The anchor is not optional, so it is spent before the budget is consulted.
  let remaining = budgetTokens - docTokens(anchor.doc, charsPerToken);
  let dropped = 0;

  for (const entry of ranked) {
    if (sources.length >= MAX_SOURCES || remaining <= MIN_SOURCE_TOKENS) {
      dropped += 1;
      continue;
    }

    const whole = docTokens(entry.doc, charsPerToken);
    if (whole <= remaining) {
      sources.push({
        noteId: entry.candidate.noteId,
        title: entry.candidate.title,
        courseId: entry.candidate.courseId,
        doc: entry.doc,
        ...(entry.moment && { moment: entry.moment }),
        reason: entry.reason ?? defaultReason(entry.candidate),
        truncated: false,
        score: entry.candidate.fused ?? entry.candidate.score,
        trace: sourceTrace(entry.candidate, entry.doc, keywords, null),
      });
      remaining -= whole;
      continue;
    }

    const window = headingSectionWindow(
      entry.doc,
      keywords,
      remaining,
      charsPerToken,
      focusBlock(entry.candidate),
    );
    if (!window) {
      dropped += 1;
      continue;
    }
    sources.push({
      noteId: entry.candidate.noteId,
      title: entry.candidate.title,
      courseId: entry.candidate.courseId,
      doc: window.doc,
      ...(entry.moment &&
        entry.candidate.semanticBlock &&
        entry.candidate.semanticBlock - 1 >= window.startBlock &&
        entry.candidate.semanticBlock - 1 <= window.endBlock && { moment: entry.moment }),
      reason: entry.reason ?? defaultReason(entry.candidate),
      truncated: true,
      score: entry.candidate.fused ?? entry.candidate.score,
      trace: sourceTrace(entry.candidate, entry.doc, keywords, {
        heading: window.heading,
        startBlock: window.startBlock,
        endBlock: window.endBlock,
      }),
    });
    remaining -= docTokens(window.doc, charsPerToken);
  }

  return { sources, droppedCount: dropped };
}

/** A link is the student's own judgement and outranks either search. */
function defaultReason(candidate: Candidate): RetrievedSource['reason'] {
  if (candidate.linked) return 'link';
  return candidate.score <= 0 && (candidate.meaning ?? 0) > 0 ? 'meaning' : 'search';
}

/** The zero-based block a meaning match points at, only for a text-less match
 * on a passage: a text hit's keywords locate its section better. */
function focusBlock(candidate: Candidate): number | undefined {
  if (candidate.score > 0) return undefined;
  return candidate.semanticBlock ? candidate.semanticBlock - 1 : candidate.proseBlock;
}

export interface HeadingSectionWindow {
  doc: NoteDoc;
  /** Heading of the best-matching section, or `null` for a preamble/unheaded note. */
  heading: string | null;
  /** Inclusive top-level block indexes in the source document. */
  startBlock: number;
  endBlock: number;
}

interface HeadingSection extends HeadingSectionWindow {
  markdown: string;
  tokens: number;
}

/**
 * The contiguous run of heading sections around the best-matching one that
 * fits in `budgetTokens`.
 *
 * Headings are semantic boundaries; top-level editor blocks are not. Keeping
 * a heading with all of its following prose gives the model the claim and its
 * explanation together. An unheaded note is one section and is therefore
 * either sent whole or skipped — silently slicing arbitrary paragraphs would
 * reintroduce the old behaviour this function replaces.
 */
export function headingSectionWindow(
  doc: NoteDoc,
  keywords: string[],
  budgetTokens: number,
  charsPerToken?: number,
  /** Zero-based top-level block to centre on instead of the keywords. */
  focus?: number,
): HeadingSectionWindow | null {
  const sections = headingSections(doc, charsPerToken);
  if (!sections.length) return null;

  const focused =
    focus === undefined
      ? -1
      : sections.findIndex(
          (section) => section.startBlock <= focus && focus <= section.endBlock,
        );
  const best = focused >= 0 ? focused : bestSectionIndex(sections, keywords);
  let low = best;
  let high = best;
  let used = sections[best]?.tokens ?? Infinity;
  if (used > budgetTokens) {
    const section = sections[best];
    return focus !== undefined && focused >= 0 && section
      ? blockWindow(doc, section, focus, budgetTokens, charsPerToken)
      : null;
  }

  // Grow by the cheaper neighbour so the window stays centred on the match
  // while spending the budget on complete semantic units.
  while (low > 0 || high < sections.length - 1) {
    const before = low > 0 ? (sections[low - 1]?.tokens ?? Infinity) : Infinity;
    const after =
      high < sections.length - 1 ? (sections[high + 1]?.tokens ?? Infinity) : Infinity;
    const takeBefore = before <= after;
    const cost = takeBefore ? before : after;
    if (!Number.isFinite(cost) || used + cost > budgetTokens) break;
    used += cost;
    if (takeBefore) low -= 1;
    else high += 1;
  }

  const first = sections[low];
  const last = sections[high];
  const matched = sections[best];
  if (!first || !last || !matched) return null;
  return {
    doc: { type: 'doc', content: doc.content.slice(first.startBlock, last.endBlock + 1) },
    heading: matched.heading,
    startBlock: first.startBlock,
    endBlock: last.endBlock,
  };
}

/**
 * The blocks around one passage inside a section too long to send whole — a
 * transcript, which has no headings at all, or the one heading an appended
 * transcript sits under. Only for a meaning match that named its passage:
 * each transcript paragraph is a stretch of the lecture anchored to its time,
 * so the neighbours of the matched one are the moment the student asked
 * about. Without a named passage the rule above stands, and an unheaded note
 * is never sliced.
 */
function blockWindow(
  doc: NoteDoc,
  section: HeadingSection,
  focus: number,
  budgetTokens: number,
  charsPerToken?: number,
): HeadingSectionWindow | null {
  const cost = (index: number) => {
    const block = doc.content[index];
    return block ? docTokens({ type: 'doc', content: [block] }, charsPerToken) : Infinity;
  };
  let used = cost(focus);
  if (used > budgetTokens) return null;
  let low = focus;
  let high = focus;
  while (low > section.startBlock || high < section.endBlock) {
    const before = low > section.startBlock ? cost(low - 1) : Infinity;
    const after = high < section.endBlock ? cost(high + 1) : Infinity;
    const takeBefore = before <= after;
    const next = takeBefore ? before : after;
    if (!Number.isFinite(next) || used + next > budgetTokens) break;
    used += next;
    if (takeBefore) low -= 1;
    else high += 1;
  }
  return {
    doc: { type: 'doc', content: doc.content.slice(low, high + 1) },
    heading: section.heading,
    startBlock: low,
    endBlock: high,
  };
}

function headingSections(doc: NoteDoc, charsPerToken?: number): HeadingSection[] {
  if (!doc.content.length) return [];
  const starts = [0];
  for (let index = 1; index < doc.content.length; index += 1) {
    if (doc.content[index]?.type === 'heading') starts.push(index);
  }

  return starts.map((startBlock, position) => {
    const endBlock = (starts[position + 1] ?? doc.content.length) - 1;
    const content = doc.content.slice(startBlock, endBlock + 1);
    const first = content[0];
    const markdown = docToMarkdown({ type: 'doc', content });
    return {
      doc: { type: 'doc', content },
      heading: first?.type === 'heading' ? nodeText(first) : null,
      startBlock,
      endBlock,
      markdown,
      tokens: estimateTokens(markdown, charsPerToken) + MARK_TOKENS * content.length,
    };
  });
}

function bestSectionIndex(sections: HeadingSection[], keywords: string[]): number {
  if (!keywords.length) return 0;
  let best = 0;
  let bestHits = -1;
  sections.forEach((section, index) => {
    const folded = fold(section.markdown);
    const heading = fold(section.heading ?? '');
    const hits = keywords.reduce(
      (total, term) =>
        total + (folded.includes(term) ? 1 : 0) + (heading.includes(term) ? 1 : 0),
      0,
    );
    if (hits > bestHits) {
      bestHits = hits;
      best = index;
    }
  });
  return best;
}

function nodeText(node: DocNode): string {
  return `${node.text ?? ''}${(node.content ?? []).map(nodeText).join('')}`;
}

function matchingKeywords(title: string, doc: NoteDoc, keywords: string[]): string[] {
  const haystack = fold(`${title}\n${docToMarkdown(doc)}`);
  return keywords.filter((keyword) => haystack.includes(keyword));
}

function sourceTrace(
  candidate: Candidate &
    Partial<Pick<FusedCandidate, 'fused' | 'normalizedTextScore' | 'recencyScore'>>,
  doc: NoteDoc,
  keywords: string[],
  section: RetrievalSourceTrace['section'],
): RetrievalSourceTrace {
  return {
    matchedKeywords: matchingKeywords(candidate.title, doc, keywords),
    rawTextScore: candidate.score,
    normalizedTextScore: candidate.normalizedTextScore ?? 0,
    meaningScore: candidate.meaning ?? 0,
    linked: candidate.linked,
    recencyScore: candidate.recencyScore ?? 0,
    fusedScore: candidate.fused ?? candidate.score,
    section,
  };
}
