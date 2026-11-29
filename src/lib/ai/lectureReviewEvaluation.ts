/**
 * How good the lecture review is, as numbers (plan §4 item 4).
 *
 * The scorer knows nothing about providers or prompts: it takes a lecture with
 * planted gaps and what a review proposed for it. A planted gap is found when
 * a proposal holds one word from each of its groups, so any phrasing counts.
 * A missed point that matches no gap is a false insertion — including one that
 * repeats what the student already wrote, which is the failure that matters.
 */
import type { NoteDoc } from '@/lib/schema';
import { localDay } from '@/lib/utils/calendar';
import type { SaidParagraph } from '@/lib/review/lecture';
import type { ReviewProposal } from './lectureReview';

/** Every group must contribute a word; within one, any word will do. */
export type Keywords = string[][];

export interface ReviewEvalCase {
  id: string;
  language: 'fr' | 'en';
  /** `YYYY-MM-DD`. */
  day: string;
  recordingId: string;
  doc: NoteDoc;
  said: SaidParagraph[];
  /** Slide text by anchor key, for blocks that carry a `slideAnchor`. */
  slides?: ReadonlyMap<string, string>;
  missed: Keywords[];
  stressed: Keywords[];
  tasks: { words: Keywords; due: string | null }[];
}

export interface ReviewCaseResult {
  caseId: string;
  missedFound: number;
  missedPlanted: number;
  falseInsertions: number;
  stressedFound: number;
  stressedPlanted: number;
  falseStressed: number;
  tasksFound: number;
  tasksPlanted: number;
  falseTasks: number;
  unreadable: number;
  wallMs: number;
  error?: string;
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function matches(text: string, words: Keywords): boolean {
  const folded = fold(text);
  return words.every((group) => group.some((word) => folded.includes(fold(word))));
}

/** Each proposal answers at most one planted item, so a list of near-identical
 * rows cannot count as several finds. */
function pair<T>(
  proposals: T[],
  planted: ((proposal: T) => boolean)[],
): { found: number; extra: number } {
  const left = [...proposals];
  let found = 0;
  for (const test of planted) {
    const at = left.findIndex(test);
    if (at < 0) continue;
    left.splice(at, 1);
    found += 1;
  }
  return { found, extra: left.length };
}

export function scoreReviewCase(
  testCase: ReviewEvalCase,
  outcome: {
    proposals: ReviewProposal[];
    unreadable: number;
    wallMs: number;
    error?: string;
  },
): ReviewCaseResult {
  const { proposals } = outcome;
  const missed = pair(
    proposals.filter((entry) => entry.kind === 'missed'),
    testCase.missed.map((words) => (entry) => matches(entry.text, words)),
  );
  const stressed = pair(
    proposals.filter((entry) => entry.kind === 'stressed'),
    testCase.stressed.map((words) => (entry) => matches(entry.quote, words)),
  );
  // A deadline on the wrong day is worse than none: the student would trust it.
  const tasks = pair(
    proposals.filter((entry) => entry.kind === 'task'),
    testCase.tasks.map(
      ({ words, due }) =>
        (entry) =>
          matches(entry.title, words) &&
          (entry.dueAt ? localDay(new Date(entry.dueAt)) : null) === due,
    ),
  );
  return {
    caseId: testCase.id,
    missedFound: missed.found,
    missedPlanted: testCase.missed.length,
    falseInsertions: missed.extra,
    stressedFound: stressed.found,
    stressedPlanted: testCase.stressed.length,
    falseStressed: stressed.extra,
    tasksFound: tasks.found,
    tasksPlanted: testCase.tasks.length,
    falseTasks: tasks.extra,
    unreadable: outcome.unreadable,
    wallMs: outcome.wallMs,
    error: outcome.error,
  };
}

export function formatReviewEvaluation(
  label: string,
  results: ReviewCaseResult[],
): string {
  const sum = (pick: (result: ReviewCaseResult) => number) =>
    results.reduce((total, result) => total + pick(result), 0);
  const line = (name: string, rows: ReviewCaseResult[]) => {
    const of = (pick: (result: ReviewCaseResult) => number) =>
      rows.reduce((total, result) => total + pick(result), 0);
    return `${name.padEnd(22)} points ${of((r) => r.missedFound)}/${of((r) => r.missedPlanted)} (+${of((r) => r.falseInsertions)} false)  stressed ${of((r) => r.stressedFound)}/${of((r) => r.stressedPlanted)} (+${of((r) => r.falseStressed)})  tasks ${of((r) => r.tasksFound)}/${of((r) => r.tasksPlanted)} (+${of((r) => r.falseTasks)})  ${(of((r) => r.wallMs) / 1000).toFixed(1)} s`;
  };
  return [
    `${label}: ${results.length} lectures, ${sum((r) => r.unreadable)} unreadable parts`,
    ...results.map((result) =>
      result.error
        ? `${result.caseId.padEnd(22)} FAILED — ${result.error}`
        : line(result.caseId, [result]),
    ),
    line('total', results),
  ].join('\n');
}
