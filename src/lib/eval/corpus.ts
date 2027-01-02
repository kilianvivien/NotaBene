/**
 * The accuracy sets of 2.1 (plan §2.1 step 1), in French and English.
 *
 * `development` is for tuning. `held` is scored as totals: a harness never
 * prints one of its cases, because a case that was read has been tuned on.
 * The files are frozen. Changing a case makes every earlier score void.
 */
import { markdownToDoc } from '@/editor/markdown';
import { flattenDoc } from '@/lib/notes/docText';
import { createNote } from '@/lib/schema';
import corpus from './accuracy.json';

export const HALVES = ['development', 'held'] as const;
export const LANGUAGES = ['en', 'fr'] as const;

export { corpus };
export type EvalNote = (typeof corpus.notes)[number];

/** Dates are equal, so that recency decides nothing. */
export const EVAL_DATE = '2027-01-02T10:00:00.000Z';

export function evalNote(entry: EvalNote) {
  const doc = markdownToDoc(entry.paragraphs.join('\n\n'));
  return createNote({
    id: entry.id,
    title: entry.title,
    courseId: entry.courseId,
    doc,
    plainText: flattenDoc(doc),
    createdAt: EVAL_DATE,
    updatedAt: EVAL_DATE,
  });
}
