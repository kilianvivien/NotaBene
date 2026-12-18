import { library, type NoteQuery } from '@/lib/adapters';
import type { NoteSummary } from '@/lib/schema';

/** Text results remain usable while the local model starts or rebuilds. */
export async function semanticSupplements(
  query: NoteQuery,
  lexical: NoteSummary[],
  room = 8,
): Promise<NoteSummary[]> {
  if (!library.semanticNotes || !query.text || room <= 0) return [];
  try {
    const limit = Math.min(room, 8);
    const matches = await library.semanticNotes({ ...query, offset: 0, limit });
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
