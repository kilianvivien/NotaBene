import type { NoteSummary } from '@/lib/schema';

/** Why a note is in a search's results. Every suggestion's one-line reason is
 * under `why` in the locales and drawn as `.nb-why`, so search, Related notes,
 * the graph and the lecture review say the same thing in the same words. */
export function matchReason(note: NoteSummary) {
  if (note.semanticBlock === undefined) return 'why.words';
  if (note.mostWords) return 'why.mostWords';
  return note.semanticBlock ? 'why.transcript' : 'why.meaning';
}
