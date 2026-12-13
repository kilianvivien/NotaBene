/**
 * Which notes are about the same thing as this one (plan §4 item 7).
 *
 * Pure: the reads are in `relatedCommands.ts`. No model and no index of its
 * own — the words that set this note apart, looked for in the notes the search
 * index already brought back, and a row is only ever shown with the words that
 * put it there.
 */
import type { DocNode, NoteDoc } from '@/lib/schema';
import { inlineText, transcriptSections } from '@/lib/review/lecture';
import { fold } from '@/lib/search/fold';
import { isContentWord } from '@/lib/search/keywords';

export interface KeyTerm {
  /** What is searched for: folded and without a plural ending, because the
   * index matches prefixes. */
  key: string;
  /** As the student wrote it. */
  text: string;
  weight: number;
}

export interface RelatedCandidate {
  noteId: string;
  title: string;
  courseId: string | null;
  doc: NoteDoc;
}

export interface RelatedNote {
  noteId: string;
  title: string;
  courseId: string | null;
  /** The shared words, the most telling first. */
  terms: string[];
  /** The note both are linked with, where that is the reason. */
  via: string | null;
}

export const MAX_RELATED = 5;
/** Enough to describe a note; FTS prefix terms cost more than they find past it. */
const MAX_KEY_TERMS = 14;
const TITLE_WEIGHT = 4;
const HEADING_WEIGHT = 2;
const TERMS_SHOWN = 3;
/** One shared word is a coincidence. */
const MIN_SHARED = 2;
/** Less than this much of what sets the note apart is not being about it. */
const MIN_SHARE = 0.12;
/** A row far below the best one is there because the list had room. */
const MIN_OF_BEST = 0.35;
const SAME_COURSE = 1.1;

/** A plural and its singular are one word. Crude on purpose: a stem is only
 * ever used as a prefix, so cutting too little is harmless. */
function stem(folded: string): string {
  return folded.length > 4 && /[^s][sx]$/.test(folded) ? folded.slice(0, -1) : folded;
}

function words(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The note's own blocks: what was said in the room is not what it is about. */
function ownBlocks(doc: NoteDoc): { text: string; heading: boolean }[] {
  const sections = transcriptSections(doc);
  const blocks: { text: string; heading: boolean }[] = [];
  const visit = (node: DocNode) => {
    if (node.type === 'codeBlock') return;
    if (node.type === 'paragraph' || node.type === 'heading') {
      blocks.push({ text: inlineText(node), heading: node.type === 'heading' });
      return;
    }
    for (const child of node.content ?? []) visit(child);
  };
  doc.content.forEach((node, index) => {
    if (!sections.some(({ start, end }) => index >= start && index < end)) visit(node);
  });
  return blocks;
}

export function relatedExcerpt(title: string, doc: NoteDoc) {
  return [title, ...ownBlocks(doc).map((block) => block.text)]
    .join(' ')
    .replace(/\s+/g, ' ')
    .slice(0, 800);
}

export function keyTerms(title: string, doc: NoteDoc): KeyTerm[] {
  const found = new Map<string, { text: string; place: number; count: number }>();
  const add = (text: string, place: number) => {
    for (const word of words(text)) {
      if (!isContentWord(word)) continue;
      const key = stem(fold(word));
      const seen = found.get(key);
      if (seen) {
        seen.count += 1;
        seen.place = Math.max(seen.place, place);
      } else {
        found.set(key, { text: word, place, count: 1 });
      }
    }
  };
  add(title, TITLE_WEIGHT);
  for (const { text, heading } of ownBlocks(doc)) add(text, heading ? HEADING_WEIGHT : 1);

  return (
    [...found]
      .map(([key, { text, place, count }]) => ({
        key,
        text,
        // Short words are rarely what a note is about.
        weight: place * (1 + Math.log(count)) * Math.min(1, key.length / 6),
      }))
      // A bare number — a year, a page, "Week 4" — finds every other one.
      .filter(({ key }) => !/^\d+$/.test(key))
      .sort((left, right) => right.weight - left.weight)
      .slice(0, MAX_KEY_TERMS)
  );
}

/** Which of `terms` a candidate holds, in its title or in what was written. */
function sharedTerms(terms: KeyTerm[], candidate: RelatedCandidate): KeyTerm[] {
  const text = [candidate.title, ...ownBlocks(candidate.doc).map(({ text }) => text)];
  const tokens = [...new Set(text.flatMap((part) => words(fold(part))))];
  return terms.filter(({ key }) =>
    // A short key as a prefix is a different word: "cell" is not "cellist".
    tokens.some((token) =>
      key.length < 5 ? stem(token) === key : token.startsWith(key),
    ),
  );
}

export function rankRelated(
  source: { courseId: string | null; terms: KeyTerm[] },
  candidates: RelatedCandidate[],
): RelatedNote[] {
  const shared = candidates.map((candidate) => ({
    candidate,
    terms: sharedTerms(source.terms, candidate),
  }));
  const holders = new Map<string, number>();
  for (const { terms } of shared) {
    for (const { key } of terms) holders.set(key, (holders.get(key) ?? 0) + 1);
  }
  // A word half the candidates hold says little about any of them.
  const value = ({ key, weight }: KeyTerm) =>
    weight * Math.log(1 + candidates.length / (holders.get(key) ?? 1));
  const total = source.terms.reduce((sum, { weight }) => sum + weight, 0) || 1;

  const scored = shared
    .filter(
      ({ terms }) =>
        terms.length >= MIN_SHARED &&
        terms.reduce((sum, { weight }) => sum + weight, 0) / total >= MIN_SHARE,
    )
    .map(({ candidate, terms }) => ({
      candidate,
      terms: [...terms].sort((left, right) => value(right) - value(left)),
      score:
        terms.reduce((sum, term) => sum + value(term), 0) *
        (candidate.courseId !== null && candidate.courseId === source.courseId
          ? SAME_COURSE
          : 1),
    }))
    .sort((left, right) => right.score - left.score);
  const best = scored[0]?.score ?? 0;
  return scored
    .filter(({ score }) => score >= best * MIN_OF_BEST)
    .slice(0, MAX_RELATED)
    .map(({ candidate, terms }) => ({
      noteId: candidate.noteId,
      title: candidate.title,
      courseId: candidate.courseId,
      terms: terms.slice(0, TERMS_SHOWN).map(({ text }) => text),
      via: null,
    }));
}
