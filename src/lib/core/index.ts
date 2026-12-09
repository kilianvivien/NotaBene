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
