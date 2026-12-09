/**
 * What counts as one note mentioning another: whole title, whole words,
 * case-insensitive, and no title under four characters.
 *
 * The rule itself is `notabene_core::mentions` (`src-tauri/core`), the one
 * implementation `db/graph.rs` runs natively and this file runs through WASM.
 * There is no second copy to keep in step. Two callers here — the in-memory
 * adapter, to find mentions at all, and the command that turns one into a
 * link, to find where in the document it is. Positions are UTF-16 offsets
 * into the *original* string, so `text.slice(start, end)` is the mention as
 * written.
 */
import {
  findMentionRange,
  isMentionableTitle as coreIsMentionableTitle,
  mentionKey as coreMentionKey,
  mentionSnippetAt,
  MentionIndex,
} from '@/lib/core';

/** Titles shorter than this are never offered — "Lab" would match everywhere. */
export const MIN_MENTION_TITLE_CHARS = 4;

export interface MentionMatch {
  start: number;
  end: number;
}

/** The key duplicate titles collide on; the first note to hold one keeps it. */
export function mentionKey(title: string): string {
  return coreMentionKey(title);
}

export function isMentionableTitle(title: string): boolean {
  return coreIsMentionableTitle(title);
}

/** The first whole-word occurrence of `title` in `text`, or null. */
export function findMention(text: string, title: string): MentionMatch | null {
  const found = findMentionRange(text, title);
  return found ? { start: found[0], end: found[1] } : null;
}

/** The text around a mention, for the list that offers to link it. */
export function mentionSnippet(text: string, match: MentionMatch): string {
  return mentionSnippetAt(text, match.start);
}

/**
 * Every title, one automaton: which of `titles` each text mentions, by
 * position in the list. A duplicate title belongs to its first holder. One
 * pass over each text whatever the number of titles — the per-title matchers
 * this replaced were ten times slower on a 300-note library.
 */
export function mentionScanner(titles: string[]): {
  mentionsIn(text: string): number[];
  dispose(): void;
} {
  const index = new MentionIndex(titles);
  return {
    mentionsIn: (text) => Array.from(index.mentionsIn(text)),
    dispose: () => index.free(),
  };
}
