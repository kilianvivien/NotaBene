/**
 * What Ask would send for each question of the accuracy sets, in order.
 *
 * The meaning matches come from `meaning-hits.json`, which the native harness
 * writes with this Mac's sentence models (`accuracy_baseline` in
 * `src-tauri/src/mcp/native/accuracy.rs`). So the ranking can be measured, and
 * `MEANING_SHARE` tuned on the development half, without a model.
 * `NB_ACCURACY=1` prints the scores.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { library } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { scoreRetrieval } from '@/lib/ai/retrievalEvaluation';
import { gatherAskSourcesCommand } from '@/lib/commands/retrievalCommands';
import { createNote, type NoteSummary } from '@/lib/schema';
import { corpus, EVAL_DATE, evalNote, HALVES, LANGUAGES } from './corpus';
import hits from './meaning-hits.json';

const found = hits as Record<string, Pick<NoteSummary, 'id' | 'snippet'>[]>;

beforeEach(async () => {
  await memoryLibraryAdapter.reset();
  await memoryLibraryAdapter.upsertNotes([
    createNote({ id: 'anchor', title: 'Index', updatedAt: EVAL_DATE }),
    ...corpus.notes.map(evalNote),
  ]);
});
afterEach(() => {
  delete library.semanticNotes;
});

interface Case {
  id: string;
  question: string;
  prior?: string[];
  relevantNoteIds: string[];
}

async function score(cases: Case[], meaning: boolean) {
  if (meaning)
    library.semanticNotes = async (query) =>
      Promise.all(
        (found[query.text!] ?? []).map(async ({ id, snippet }) => {
          const note = (await library.getNote(id))!;
          return { ...note, order: 0, snippet, semanticBlock: 0 };
        }),
      );
  else delete library.semanticNotes;
  const ranked = new Map<string, string[]>();
  for (const { id, question, prior } of cases) {
    const result = await gatherAskSourcesCommand({
      anchorNoteId: 'anchor',
      scope: 'library',
      question,
      priorQuestions: prior,
    });
    if (!result.ok) throw new Error(result.message);
    const ids = result.value.sources.map((source) => source.noteId);
    ranked.set(
      id,
      ids.filter((noteId) => noteId !== 'anchor'),
    );
  }
  const { hitRateAtK, meanReciprocalRank } = scoreRetrieval(cases, ranked, 5);
  return { found: Math.round(hitRateAtK * cases.length), mrr: meanReciprocalRank };
}

it('measures the sources of Ask, with text alone and with meaning', async () => {
  const rows: Record<string, string | number>[] = [];
  for (const half of HALVES)
    for (const lang of LANGUAGES) {
      const mine = (entry: { half: string; lang: string }) =>
        entry.half === half && entry.lang === lang;
      const questions = corpus.questions.filter(mine);
      const sets: [string, Case[]][] = [
        ['meaning', questions.filter((q) => q.kind === 'meaning')],
        ['words', questions.filter((q) => q.kind === 'words')],
        ['follow-up', corpus.followUps.filter(mine)],
      ];
      for (const [kind, cases] of sets) {
        const text = await score(cases, false);
        const both = await score(cases, true);
        rows.push({
          ...{ half, lang, kind, asked: cases.length },
          ...{ text: text.found, 'text MRR': text.mrr.toFixed(2) },
          ...{ both: both.found, 'both MRR': both.mrr.toFixed(2) },
        });
        // The words of a note always find it. Floors, not targets.
        if (kind === 'words') expect(both.found).toBeGreaterThanOrEqual(cases.length - 1);
      }
    }
  if (process.env.NB_ACCURACY) console.table(rows);
});

it('has a meaning answer on file for every question', () => {
  const asked = [...corpus.questions, ...corpus.followUps].map((q) => q.question);
  expect(asked.filter((question) => !found[question])).toEqual([]);
});
