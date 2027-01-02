/**
 * What the student changed in a transcript paragraph, word by word.
 *
 * Two things are read from it. A word NotaBene respelled from the course's
 * vocabulary and the student changed back must not be respelled that way
 * again. A word misheard and fixed the same way several times is a term the
 * course should know. Everything else — a sentence rewritten, a plural, an
 * accent — is ordinary editing and leaves no trace.
 */
import { codePointLength } from '@/lib/vocabulary/text';
import {
  allowSpelling,
  recordFix,
  refuseSpelling,
  wasRespelled,
} from '@/lib/refusals/refusals';
import { compactKey, distance, ELISION, inflected, MIN_TERM_LENGTH } from './vocabulary';

export interface WordFix {
  heard: string;
  written: string;
}

export interface TermOffer {
  courseId: string;
  /** Folded, as the memory keeps them. */
  heard: string;
  key: string;
  /** As the student spelled it. */
  term: string;
}

const tokens = (text: string) => text.split(/\s+/).filter(Boolean);
const keyOf = (word: string) => compactKey(word.replace(ELISION, ''));
/** The word alone: no elided article, no punctuation around it. */
const bare = (word: string) =>
  word.replace(ELISION, '').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** Past this a paragraph was pasted over, and comparing it says nothing. */
const MAX_WORDS = 600;

/** The words replaced by other words, in order. Two may stand for one. */
export function wordFixes(before: string, after: string): WordFix[] {
  const left = tokens(before);
  const right = tokens(after);
  if (left.length > MAX_WORDS || right.length > MAX_WORDS) return [];
  // Longest common subsequence, from the end so the walk below goes forwards.
  const width = right.length + 1;
  const table = new Uint16Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        left[i] === right[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const fixes: WordFix[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const close = () => {
    if (removed.length === added.length) {
      removed.forEach((heard, at) => fixes.push({ heard, written: added[at]! }));
    } else if (removed.length + added.length === 3 && removed.length && added.length) {
      fixes.push({ heard: removed.join(' '), written: added.join(' ') });
    }
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      close();
      i += 1;
      j += 1;
    } else if (
      j >= right.length ||
      (i < left.length && table[(i + 1) * width + j]! >= table[i * width + j + 1]!)
    ) {
      removed.push(left[i]!);
      i += 1;
    } else {
      added.push(right[j]!);
      j += 1;
    }
  }
  close();
  return fixes;
}

/** Close enough in letters to be one word misheard as the other. */
function soundsLike(heard: string, written: string): boolean {
  const limit = Math.floor(
    Math.max(codePointLength(heard), codePointLength(written)) / 2,
  );
  return distance(heard, written, limit) <= limit && !inflected(heard, written);
}

/**
 * Remember what one edited paragraph says. Returns the terms worth offering
 * to the course; the caller checks that the course does not have them.
 */
export function learnFromTranscriptEdit(
  courseId: string | null,
  scope: string,
  before: string,
  after: string,
): TermOffer[] {
  const offers: TermOffer[] = [];
  for (const { heard, written } of wordFixes(before, after)) {
    const from = keyOf(heard);
    const to = keyOf(written);
    if (!from || !to || from === to) continue;
    if (wasRespelled(scope, to, from)) {
      refuseSpelling(scope, to, from);
      continue;
    }
    allowSpelling(scope, from, to);
    // A course term belongs to a course.
    if (!courseId || codePointLength(to) < MIN_TERM_LENGTH) continue;
    if (!/\p{L}/u.test(to) || !soundsLike(from, to)) continue;
    if (recordFix(scope, from, to)) {
      offers.push({ courseId, heard: from, key: to, term: bare(written) });
    }
  }
  return offers;
}
