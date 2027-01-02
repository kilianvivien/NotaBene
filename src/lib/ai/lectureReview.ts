/**
 * The lecture review's model calls (plan §4 item 4). It writes nothing: the
 * Review tab shows every proposal, and only what the student accepts reaches
 * `applyReviewCommand`.
 *
 * What comes back is trusted for its judgement and nothing else. A position
 * outside the lists it was shown, or a quote the lecturer did not say, is the
 * shape an invented answer takes, and is dropped.
 */
import {
  AiLectureReviewResponseSchema,
  newId,
  type AiLectureReviewResponse,
} from '@/lib/schema';
import {
  findQuote,
  locatorFor,
  type MissedPoint,
  type NoteUnit,
  type SaidParagraph,
} from '@/lib/review/lecture';
import {
  reviewWindows,
  type ReviewWindow,
  type SlideTexts,
  type WindowBudget,
} from '@/lib/review/windows';
import { formatOffset } from '@/lib/recording/anchors';
import { localDay } from '@/lib/utils/calendar';
import { pool } from '@/lib/utils/pool';
import { DEFAULT_OUTPUT_TOKENS, structuredReasoningEffort } from './budgets';
import { AiError, estimateTokens, type AiRunOptions } from './client';
import { AiParseError } from './json';
import { lectureReviewPrompt } from './prompts';
import type { ResolvedProvider } from './protocols';
import { runStructured } from './structured';
import { resolveSubtaskDue } from './taskAssist';

export type ReviewKind = 'missed' | 'stressed' | 'task';
export const REVIEW_KINDS: readonly ReviewKind[] = ['missed', 'stressed', 'task'];

export type ReviewProposal =
  | ({ kind: 'missed' } & MissedPoint)
  | {
      kind: 'stressed';
      id: string;
      offsetMs: number;
      quote: string;
    }
  | {
      kind: 'task';
      id: string;
      offsetMs: number;
      title: string;
      reading: boolean;
      dueAt: string | null;
      /** What was actually said — taken from the transcript, not the answer. */
      excerpt: string;
    };

export interface LectureReviewRequest {
  provider: ResolvedProvider;
  units: NoteUnit[];
  said: SaidParagraph[];
  /** The lecture note's own recording, which every anchor names. */
  recordingId: string;
  kinds: ReadonlySet<ReviewKind>;
  /** The day the lecture was given. */
  day: Date;
  /** Titles of the note's tasks, not to be proposed again. */
  existingTasks: string[];
  /** The slides the blocks were typed against, where the note has any. */
  slides?: SlideTexts;
  language: string;
}

export interface LectureReviewOptions extends AiRunOptions {
  onWindow?(done: number, total: number): void;
  /** Everything found so far, each time a stretch of the lecture is read. */
  onFindings?(result: LectureReviewResult): void;
}

export interface LectureReviewResult {
  proposals: ReviewProposal[];
  windows: number;
  /** Stretches answered for, the unreadable ones included. Fewer than
   * `windows` when the review was stopped or failed on the way. */
  read: number;
  /** Stretches whose answer could not be read. */
  unreadable: number;
}

/** Past this, a hosted model starts skimming the middle. */
const MAX_WINDOW_TOKENS = 8_000;
/** What a local runtime is assumed to hold when it does not say. */
const LOCAL_CONTEXT_TOKENS = 8_192;
const EXCERPT_CHARS = 240;
const MAX_PER_WINDOW = 4;

/** How much of a lecture one call may carry. The answer's room comes off the
 * context first: the client clamps the output to whatever the input left, and
 * a clamped answer is a JSON document cut in half. */
export function reviewBudget(
  provider: ResolvedProvider,
  language = 'en',
  withSlides = false,
): WindowBudget {
  const { contextTokens, charsPerToken = 3.6, requiresKey } = provider.definition;
  const context = contextTokens ?? (requiresKey ? null : LOCAL_CONTEXT_TOKENS);
  const instructions = estimateTokens(
    lectureReviewPrompt({
      notes: [],
      said: [],
      slides: withSlides ? [''] : [],
      kinds: { missed: true, stressed: true, tasks: true },
      day: '2026-01-01',
      weekday: 'Thursday',
      language,
    })
      .map((message) => message.content)
      .join(''),
    charsPerToken,
  );
  const tokens = context
    ? Math.min(MAX_WINDOW_TOKENS, Math.max(600, context * 0.58 - instructions))
    : MAX_WINDOW_TOKENS;
  const chars = tokens * charsPerToken;
  // Slides come out of the transcript's share, and only when there are some.
  const slides = withSlides ? 0.14 : 0;
  return {
    saidChars: Math.floor(chars * (0.68 - slides)),
    noteChars: Math.floor(chars * 0.32),
    slideChars: Math.floor(chars * slides),
  };
}

const position = { type: 'integer', minimum: 0 };
const list = (required: string[], properties: Record<string, unknown>) => ({
  type: 'array',
  maxItems: MAX_PER_WINDOW,
  items: { type: 'object', additionalProperties: false, required, properties },
});

const REVIEW_JSON_SCHEMA = {
  name: 'notabene_lecture_review',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['missed', 'stressed', 'tasks'],
    properties: {
      missed: list(['note', 'said', 'text'], {
        note: position,
        said: position,
        text: { type: 'string', minLength: 1, maxLength: 600 },
      }),
      stressed: list(['said', 'quote'], {
        said: position,
        quote: { type: 'string', minLength: 1, maxLength: 600 },
      }),
      tasks: list(['said', 'title', 'kind', 'due'], {
        said: position,
        title: { type: 'string', minLength: 1, maxLength: 200 },
        kind: { type: 'string', enum: ['deadline', 'reading'] },
        // Empty for no date: a union is the first thing a constrained decoder
        // on a small runtime refuses.
        due: { type: 'string' },
      }),
    },
  },
};

const key = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Past this it is not the one or two short sentences that were asked for. */
const POINT_CHARS = 320;

/** A point, without what came after it: a reasoning model sometimes goes on
 * arguing with itself inside the string, up to the schema's limit. */
function pointText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= POINT_CHARS) return flat;
  const [first = flat] = /^.{40,}?[.!?…](?=\s)/u.exec(flat) ?? [];
  return first;
}

/** One window's answer, with every position turned back into what it named. */
export function readReviewAnswer(
  answer: AiLectureReviewResponse,
  window: ReviewWindow,
  request: Pick<LectureReviewRequest, 'kinds' | 'recordingId' | 'units' | 'day'>,
): ReviewProposal[] {
  const proposals: ReviewProposal[] = [];
  if (request.kinds.has('missed')) {
    for (const point of answer.missed.slice(0, MAX_PER_WINDOW)) {
      const said = window.said[point.said];
      const entry = point.note === null ? undefined : window.units[point.note];
      // No place is only an answer when there is nowhere to put it.
      if (!said || (!entry && request.units.length)) continue;
      proposals.push({
        kind: 'missed',
        id: newId(),
        after: entry ? locatorFor(entry.unit) : null,
        recordingId: request.recordingId,
        offsetMs: said.startMs,
        text: pointText(point.text),
      });
    }
  }
  if (request.kinds.has('stressed')) {
    for (const moment of answer.stressed.slice(0, MAX_PER_WINDOW)) {
      // Off by one is a miscount, not an invention: the words decide.
      const found = [moment.said, moment.said - 1, moment.said + 1]
        .map((at) => window.said[at])
        .find((piece) => piece && findQuote(piece.paragraph.text, moment.quote));
      const range = found && findQuote(found.paragraph.text, moment.quote);
      if (!found || !range) continue;
      proposals.push({
        kind: 'stressed',
        id: newId(),
        offsetMs: found.startMs,
        quote: found.paragraph.text.slice(range.start, range.end),
      });
    }
  }
  if (request.kinds.has('task')) {
    for (const task of answer.tasks.slice(0, MAX_PER_WINDOW)) {
      const said = window.said[task.said];
      if (!said) continue;
      proposals.push({
        kind: 'task',
        id: newId(),
        offsetMs: said.startMs,
        title: task.title.replace(/\s+/g, ' ').trim(),
        reading: task.kind === 'reading',
        // A day before the lecture is arithmetic gone wrong, not a deadline.
        dueAt: task.due ? resolveSubtaskDue(task.due, null, request.day) : null,
        excerpt:
          said.text.length > EXCERPT_CHARS
            ? `${said.text.slice(0, EXCERPT_CHARS - 1)}…`
            : said.text,
      });
    }
  }
  return proposals;
}

function windowsOf(request: LectureReviewRequest): ReviewWindow[] {
  return reviewWindows(
    request.units,
    request.said,
    request.recordingId,
    reviewBudget(request.provider, request.language, !!request.slides?.size),
    request.slides,
  );
}

function promptFor(request: LectureReviewRequest, window: ReviewWindow) {
  return lectureReviewPrompt({
    notes: window.units.map((entry) => entry.text),
    said: window.said.map((piece) => ({
      time: formatOffset(piece.startMs),
      text: piece.text,
    })),
    slides: window.slides,
    kinds: {
      missed: request.kinds.has('missed'),
      stressed: request.kinds.has('stressed'),
      tasks: request.kinds.has('task'),
    },
    day: localDay(request.day),
    weekday: request.day.toLocaleDateString('en', { weekday: 'long' }),
    language: request.language,
  });
}

/** What a window's answer is expected to run to: at most `MAX_PER_WINDOW` of
 * each kind. One window is allowed the whole output allowance, in case. */
const EXPECTED_ANSWER_TOKENS = 1_500;

/** What a review would send and get back, from the very prompts it would
 * send — the instructions, notes and slides repeat with every window. */
export function estimateLectureReview(request: LectureReviewRequest): number {
  const windows = windowsOf(request);
  const input = windows.reduce(
    (total, window) =>
      total +
      promptFor(request, window).reduce(
        (sum, message) =>
          sum +
          estimateTokens(message.content, request.provider.definition.charsPerToken),
        0,
      ),
    0,
  );
  return (
    input +
    DEFAULT_OUTPUT_TOKENS +
    EXPECTED_ANSWER_TOKENS * Math.max(0, windows.length - 1)
  );
}

/** Calls at once. A model on this Mac answers one at a time anyway. */
function lanes(provider: ResolvedProvider): number {
  return provider.definition.requiresKey ? 2 : 1;
}

export async function requestLectureReview(
  request: LectureReviewRequest,
  options: LectureReviewOptions = {},
): Promise<LectureReviewResult> {
  const windows = windowsOf(request);
  const { onWindow, onFindings, ...run } = options;
  const seen = new Set(request.existingTasks.map((title) => `task:${key(title)}`));
  const proposals: ReviewProposal[] = [];
  let read = 0;
  let unreadable = 0;
  let lastError: unknown;
  const result = (): LectureReviewResult => ({
    proposals: [...proposals].sort((left, right) => left.offsetMs - right.offsetMs),
    windows: windows.length,
    read,
    unreadable,
  });
  onWindow?.(0, windows.length);

  await pool(
    windows,
    lanes(request.provider),
    async (window, signal) => {
      try {
        const answer = await runStructured(
          {
            provider: request.provider,
            messages: promptFor(request, window),
            jsonSchema: REVIEW_JSON_SCHEMA,
            maxTokens: DEFAULT_OUTPUT_TOKENS,
            reasoningEffort: structuredReasoningEffort(request.provider),
            temperature: 0.1,
          },
          AiLectureReviewResponseSchema,
          { ...run, signal },
        );
        if (signal.aborted) return;
        // Of two windows that say the same thing, the first to answer keeps
        // it: a row the student may have accepted must not be taken back.
        for (const proposal of readReviewAnswer(answer, window, request)) {
          const text =
            proposal.kind === 'missed'
              ? proposal.text
              : proposal.kind === 'stressed'
                ? proposal.quote
                : proposal.title;
          const identity = `${proposal.kind}:${key(text)}`;
          if (seen.has(identity)) continue;
          seen.add(identity);
          proposals.push(proposal);
        }
      } catch (error) {
        // One garbled answer must not cost the student the other nine. A
        // refused key or a lost connection would fail all ten the same way.
        const garbled =
          error instanceof AiParseError ||
          (error instanceof AiError && error.code === 'output_truncated');
        if (!garbled || signal.aborted) throw error;
        unreadable += 1;
        lastError = error;
      }
      read += 1;
      onWindow?.(read, windows.length);
      onFindings?.(result());
    },
    run.signal,
  );
  if (windows.length && unreadable === windows.length) throw lastError;
  return result();
}
