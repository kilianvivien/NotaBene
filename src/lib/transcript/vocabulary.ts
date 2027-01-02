/**
 * The lecture's own words, put to work on its transcript (plan §10.3).
 *
 * A recogniser mishears exactly the words a course is made of — "thylakoïdes"
 * comes back "thyloïdes", "photosynthèse" as "photo santes" — and those are
 * the words the student already has: typed into the lecture note while it was
 * being recorded, harvested from the course's notes, curated as its terms.
 * They are used twice:
 *
 * 1. **Before**, as the engine's hints (Apple's contextual strings, Mistral's
 *    `context_bias`): curated terms first, then in turn the words of the
 *    slides and of the lecture note, then the course's.
 * 2. **After**, on the words the engine was unsure of — the highlighted ones.
 *    A doubtful word (or two adjacent ones) close enough to a term is given
 *    the term's spelling. It stays highlighted: the vocabulary is evidence,
 *    not proof, and the student still gets the last word.
 *
 * Only doubtful words are touched. A confident "cycles" next to the term
 * "cycle" is a plural, not a mistake.
 */
import type { CourseTerm, TranscriptWord } from '@/lib/schema';
import {
  codePointLength,
  createHarvester,
  foldKey,
  type HarvestedTerm,
} from '@/lib/vocabulary';
import { REVIEW_CONFIDENCE } from './document';
import type { TranscriptParagraph } from './paragraphs';

export interface LectureTerm {
  term: string;
  /** `foldKey(term)` with everything but letters and digits removed, so
   * "photo santes" can meet "photosynthèse". */
  key: string;
  source: 'curated' | 'slide' | 'note' | 'course';
}

/** Shorter than this, a near miss is as likely another word as a typo. */
export const MIN_TERM_LENGTH = 5;

/** How much of a term may differ and still be it: "thyloïdes" is two
 * letters from the eleven of "thylakoïdes". */
const MAX_DISTANCE_RATIO = 0.25;

/** Letters and digits only: "tous," and "photo santes" compare as words. */
export function compactKey(value: string): string {
  return foldKey(value).replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * The vocabulary for one lecture, best first: the course's accepted terms,
 * the words of the slides shown and of the note the lecture was recorded in,
 * then the course's harvest. Rejected terms are never included — a term on that list is one
 * the student said is wrong.
 */
export function lectureVocabulary(input: {
  curated: CourseTerm[];
  /** The text of each slide the note was typed beside. */
  slides?: string[];
  note: { id: string; title: string; plainText: string };
  harvested: HarvestedTerm[];
}): LectureTerm[] {
  const rejected = new Set(
    input.curated
      .filter((term) => term.status !== 'accepted')
      .map((term) => compactKey(term.term)),
  );
  const seen = new Set<string>();
  const terms: LectureTerm[] = [];
  const add = (term: string, source: LectureTerm['source']) => {
    const key = compactKey(term);
    if (codePointLength(key) < MIN_TERM_LENGTH || seen.has(key) || rejected.has(key)) {
      return;
    }
    seen.add(key);
    terms.push({ term, key, source });
  };

  for (const term of input.curated) {
    if (term.status === 'accepted') add(term.term, 'curated');
  }
  // One note, so a word the student typed once is already a word of this
  // lecture: no recurrence required, unlike the course harvest.
  const noteHarvest = createHarvester({ minNotes: 1, minCount: 1, limit: 500 });
  noteHarvest.add(input.note);
  const slideHarvest = createHarvester({ minNotes: 1, minCount: 1, limit: 500 });
  (input.slides ?? []).forEach((plainText, page) =>
    slideHarvest.add({ id: `slide-${page}`, title: '', plainText }),
  );
  const fromNote = noteHarvest.finish();
  const fromSlides = slideHarvest.finish();
  // One of each in turn: an engine takes a hundred hints at most, thirty for
  // Albert, and a long note or a wordy deck must not take them all. The slide
  // goes first, since its spelling was checked and the note was typed in haste.
  for (let at = 0; at < Math.max(fromNote.length, fromSlides.length); at += 1) {
    const [slide, typed] = [fromSlides[at], fromNote[at]];
    if (slide) add(slide.term, 'slide');
    if (typed) add(typed.term, 'note');
  }
  for (const term of input.harvested) add(term.term, 'course');
  return terms;
}

/** What goes to the engine as hints: the head of the vocabulary. */
export function hintTerms(vocabulary: LectureTerm[], max: number): string[] {
  return vocabulary.slice(0, max).map((term) => term.term);
}

/** Levenshtein distance, stopping early once it cannot come in under `limit`. */
export function distance(a: string, b: string, limit: number): number {
  const left = [...a];
  const right = [...b];
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + cost,
      );
      best = Math.min(best, current[j]!);
    }
    if (best > limit) return limit + 1;
    previous = current;
  }
  return previous[right.length]!;
}

/** What French and English put at the end of a word to agree or conjugate. */
const ENDINGS = new Set(
  ['', 's', 'e', 'es', 'd', 'ed', 'r', 'er', 'ing', 'ly', 'x', 'nt', 'ent', 'ez'].concat([
    'ait',
    'aient',
    'ant',
    'ants',
    'ante',
    'antes',
    'ee',
    'ees',
  ]),
);

/** The same word with another ending: "doubled" beside "doubles". */
export function inflected(a: string, b: string): boolean {
  let same = 0;
  while (same < a.length && a[same] === b[same]) same += 1;
  // The shared part may hold the first letter of both endings.
  return [same, same - 1].some(
    (at) => at >= 4 && ENDINGS.has(a.slice(at)) && ENDINGS.has(b.slice(at)),
  );
}

/** "l’", "d’", "qu’": a word of its own that a recogniser writes attached. */
export const ELISION =
  /^([^\p{L}\p{N}]*(?:[cdjlmnst]|qu|lorsqu|puisqu|jusqu)['’])(?=\p{L})/iu;

/** Whether the student changed this respelling back before, by folded key. */
export type RefusedSpelling = (heard: string, term: string) => boolean;

/** The closest term to `key`, if one is close enough — and not merely the
 * same word inflected, which is a grammatical difference, not a mishearing. */
function closestTerm(
  key: string,
  vocabulary: LectureTerm[],
  refused: RefusedSpelling,
): LectureTerm | null {
  const length = codePointLength(key);
  if (length < MIN_TERM_LENGTH - 1) return null;
  let best: { term: LectureTerm; distance: number } | null = null;
  for (const term of vocabulary) {
    if (term.key === key) return null; // already spelled as the course spells it
    const limit = Math.floor(codePointLength(term.key) * MAX_DISTANCE_RATIO);
    if (!limit) continue;
    const found = distance(key, term.key, limit);
    if (found > limit) continue;
    if (inflected(key, term.key) || refused(key, term.key)) continue;
    if (!best || found < best.distance) best = { term, distance: found };
  }
  return best?.term ?? null;
}

/** "Thyloïdes," → "Thylakoïdes,": the term's letters, the heard word's
 * capital and punctuation. */
function respell(heard: string, term: string): string {
  const elided = ELISION.exec(heard)?.[1] ?? '';
  const match = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(
    heard.slice(elided.length),
  );
  const [, outside = '', core = heard, after = ''] = match ?? [];
  const before = elided + outside;
  const capital = /^\p{Lu}/u.test(core) && /^\p{Ll}/u.test(term);
  const spelled = capital ? term[0]!.toUpperCase() + term.slice(1) : term;
  return `${before}${spelled}${after}`;
}

function doubtful(word: TranscriptWord): boolean {
  return word.confidence !== null && word.confidence < REVIEW_CONFIDENCE;
}

/**
 * Respell the doubtful words that are near misses of the lecture's
 * vocabulary. Returns new paragraphs and how many corrections were made; a
 * corrected word keeps its (low) confidence, so it stays highlighted.
 */
export function correctFromVocabulary(
  paragraphs: TranscriptParagraph[],
  vocabulary: LectureTerm[],
  refused: RefusedSpelling = () => false,
): {
  paragraphs: TranscriptParagraph[];
  corrected: number;
  /** What was changed, folded, so that changing it back can be noticed. */
  respelled: { heard: string; term: string }[];
} {
  if (!vocabulary.length) return { paragraphs, corrected: 0, respelled: [] };
  const known = new Set(vocabulary.map((term) => term.key));
  const keyOf = (text: string) => compactKey(text.replace(ELISION, ''));
  const respelled: { heard: string; term: string }[] = [];
  const result = paragraphs.map((paragraph) => {
    const words: TranscriptWord[] = [];
    for (let index = 0; index < paragraph.words.length; index += 1) {
      const word = paragraph.words[index]!;
      if (!doubtful(word)) {
        words.push(word);
        continue;
      }
      // Two doubtful words that are one term misheard as two.
      const next = paragraph.words[index + 1];
      if (next && doubtful(next)) {
        const both = keyOf(`${word.text}${next.text}`);
        const pair = closestTerm(both, vocabulary, refused);
        // "la fonction" is two words, not "fonction" misheard: a term that is
        // already there, or that is all of the pair but a word, is no merge.
        const whole =
          pair &&
          !known.has(keyOf(word.text)) &&
          !known.has(keyOf(next.text)) &&
          !both.startsWith(pair.key) &&
          !both.endsWith(pair.key);
        if (pair && whole) {
          words.push({
            text: respell(`${word.text}${next.text}`, pair.term),
            start: word.start,
            end: next.end,
            confidence: Math.min(word.confidence!, next.confidence!),
          });
          respelled.push({ heard: both, term: pair.key });
          index += 1;
          continue;
        }
      }
      const heard = keyOf(word.text);
      const single = closestTerm(heard, vocabulary, refused);
      if (single) {
        words.push({ ...word, text: respell(word.text, single.term) });
        respelled.push({ heard, term: single.key });
      } else {
        words.push(word);
      }
    }
    return { ...paragraph, words };
  });
  return { paragraphs: result, corrected: respelled.length, respelled };
}
