import type { NoteSummary } from '@/lib/schema';

export function matchReason(note: NoteSummary) {
  if (note.semanticBlock === undefined) return 'noteList.textMatch';
  return note.semanticBlock ? 'noteList.transcriptMeaning' : 'noteList.meaning';
}
