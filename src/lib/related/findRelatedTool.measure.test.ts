/**
 * `find_related`, the tool, measured on the labelled corpus (a 1.6 exit
 * criterion). `related.test.ts` scores the inspector's *Related notes*; the
 * tool adds links both ways and unlinked mentions, which is what a model
 * actually receives, so it is scored here separately.
 *
 * A measurement, not a tuning loop: the floors are set under what was
 * measured when this was written (1.6), on both halves, and nothing was
 * changed to reach them. Never tune against the `held` half.
 * `NB_RELATED=1` prints the figures and every miss.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import { library } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { findRelatedForToolCommand } from '@/lib/commands/relatedCommands';
import { flattenDoc } from '@/lib/notes/docText';
import { createNote } from '@/lib/schema';
import { RELATED_FIXTURES, type RelatedFixture } from './fixtures';

async function seed(): Promise<void> {
  for (const { id, course, title, markdown } of RELATED_FIXTURES) {
    const doc = markdownToDoc(markdown);
    await library.upsertNote(
      createNote({ id, title, doc, plainText: flattenDoc(doc), courseId: course }),
    );
  }
}

async function score(fixtures: RelatedFixture[]) {
  let shown = 0;
  let right = 0;
  let wanted = 0;
  const misses: string[] = [];
  const reasons: Record<string, number> = {};
  for (const fixture of fixtures) {
    const result = await findRelatedForToolCommand({ noteId: fixture.id });
    if (!result.ok) throw new Error(result.message);
    const rows = result.value.related;
    const hits = rows.filter((row) => fixture.related.includes(row.noteId)).length;
    shown += rows.length;
    right += hits;
    wanted += fixture.related.length;
    for (const row of rows) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
    if (hits < fixture.related.length || hits < rows.length) {
      misses.push(
        `${fixture.id}: ${rows.map((row) => `${row.noteId}[${row.reason}]`).join(' ') || '—'}`,
      );
    }
  }
  return {
    notes: fixtures.length,
    precision: right / Math.max(1, shown),
    recall: right / Math.max(1, wanted),
    reasons,
    misses,
  };
}

beforeEach(() => memoryLibraryAdapter.reset());

describe('find_related on the labelled corpus', () => {
  it('measures the tool on both halves', async () => {
    await seed();
    const tuned = await score(RELATED_FIXTURES.filter((fixture) => !fixture.held));
    const held = await score(RELATED_FIXTURES.filter((fixture) => fixture.held));
    if (process.env.NB_RELATED) console.log(JSON.stringify({ tuned, held }, null, 2));
    // Measured 1.6: see the PR for the figures. Floors only, never targets.
    expect(tuned.recall).toBeGreaterThanOrEqual(0.9);
    expect(tuned.precision).toBeGreaterThanOrEqual(0.85);
    expect(held.recall).toBeGreaterThanOrEqual(0.9);
    expect(held.precision).toBeGreaterThanOrEqual(0.85);
  });
});
