import { library, type Correction, type NoteQuery } from '@/lib/adapters';
import { inlineText } from '@/lib/review/lecture';
import type { NoteDoc, NoteSummary } from '@/lib/schema';

/** Text results remain usable while the local model starts or rebuilds. */
export async function semanticSupplements(
  query: NoteQuery,
  lexical: NoteSummary[],
  room = 8,
  typed = false,
): Promise<NoteSummary[]> {
  if (!library.semanticNotes || !query.text || room <= 0) return [];
  try {
    const limit = Math.min(room, 8);
    const matches = await library.semanticNotes({ ...query, offset: 0, limit }, typed);
    const seen = new Set(lexical.map((note) => note.id));
    return matches
      .filter((note) => {
        if (note.semanticBlock === undefined || seen.has(note.id)) return false;
        seen.add(note.id);
        return true;
      })
      .slice(0, limit);
  } catch {
    return [];
  }
}

/** The query with its typing mistakes corrected, or nothing to suggest. Only
 * ever offered: the field keeps what was typed until the student takes it. */
export async function suggestedQuery(
  raw: string,
  query: NoteQuery,
): Promise<string | null> {
  if (!library.searchCorrections || !query.text) return null;
  const corrections = await library.searchCorrections(query).catch(() => []);
  const suggested = applyCorrections(raw, corrections);
  return suggested === raw ? null : suggested;
}

/** Quoted phrases, excluded words and `key:value` filters stay as typed. */
export function applyCorrections(raw: string, corrections: Correction[]): string {
  const words = new Map(corrections.map(({ from, to }) => [from, to]));
  return raw.replace(/-?(?:[^\s":]+:)?"[^"]*"?|\S+/gu, (token) =>
    /^-|"|^[^\s:]+:\S/u.test(token)
      ? token
      : token.replace(/[\p{L}\p{N}]+/gu, (word) => words.get(word) ?? word),
  );
}

// Prose excerpts can start in a paragraph and run across block boundaries.
// Prefer a distinctive fragment over guessing when the note has since moved.
export function prosePassage(doc: NoteDoc, snippet: string): number | undefined {
  const blocks = doc.content.map((node) => inlineText(node).replace(/\s+/g, ' ').trim());
  const sample = snippet.replace(/\s+/g, ' ').trim();
  for (let offset = 0; offset < sample.length; offset += 16) {
    const part = sample.slice(offset, offset + 32).trim();
    if (part.length < 12) break;
    const index = blocks.findIndex((text) => text.includes(part));
    if (index >= 0 && !blocks.some((text, i) => i !== index && text.includes(part)))
      return index;
  }
}
