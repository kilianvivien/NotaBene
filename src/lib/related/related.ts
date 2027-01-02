/** The inspector and Agent use the native MCP ranker through WASM. */
import {
  maxRelated,
  relatedKeyTermsJson,
  relatedExcerptJson,
  rankRelatedJson,
  pruneRelatedJson,
} from '@/lib/core';
import type { NoteDoc } from '@/lib/schema';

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
  /** The reason is the meaning, as the search model reads both notes. */
  close?: boolean;
}

export const MAX_RELATED = maxRelated;

export function relatedExcerpt(title: string, doc: NoteDoc) {
  return relatedExcerptJson(title, JSON.stringify(doc));
}

export function keyTerms(title: string, doc: NoteDoc): KeyTerm[] {
  return JSON.parse(relatedKeyTermsJson(title, JSON.stringify(doc)));
}

export function rankRelated(
  source: { courseId: string | null; terms: KeyTerm[] },
  candidates: RelatedCandidate[],
): RelatedNote[] {
  return JSON.parse(
    rankRelatedJson(
      source.courseId,
      JSON.stringify(source.terms),
      JSON.stringify(candidates),
    ),
  );
}

export function pruneRelated(
  rows: RelatedNote[],
  scores: readonly number[],
): RelatedNote[] {
  return JSON.parse(pruneRelatedJson(JSON.stringify(rows), Float64Array.from(scores)));
}
