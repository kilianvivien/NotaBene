import { beforeEach, describe, expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import { library } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { findRelatedCommand } from '@/lib/commands/relatedCommands';
import { flattenDoc } from '@/lib/notes/docText';
import { createNote, type DocNode, type Note } from '@/lib/schema';
import { RELATED_FIXTURES, type RelatedFixture } from './fixtures';
import { keyTerms, type RelatedNote } from './related';

async function add(
  id: string,
  title: string,
  markdown: string,
  fields: Partial<Note> = {},
): Promise<void> {
  const doc = markdownToDoc(markdown);
  await memoryLibraryAdapter.upsertNote(
    createNote({ id, title, doc, plainText: flattenDoc(doc), ...fields }),
  );
}

async function seed(): Promise<void> {
  for (const { id, course, title, markdown } of RELATED_FIXTURES) {
    await add(id, title, markdown, { courseId: course });
  }
}

async function related(id: string): Promise<RelatedNote[]> {
  const result = await findRelatedCommand(id);
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

/** Of what was shown, how much belongs there; of what belongs, how much was. */
async function score(fixtures: RelatedFixture[]) {
  let shown = 0;
  let right = 0;
  let wanted = 0;
  const wrong: string[] = [];
  for (const fixture of fixtures) {
    const rows = await related(fixture.id);
    const hits = rows.filter((row) => fixture.related.includes(row.noteId)).length;
    shown += rows.length;
    right += hits;
    wanted += fixture.related.length;
    const ids = rows.map((row) => `${row.noteId}(${row.terms.join(',')})`);
    if (hits < fixture.related.length || hits < rows.length) {
      wrong.push(`${fixture.id}: ${ids.join(' ') || '—'}`);
    }
  }
  return { precision: right / Math.max(1, shown), recall: right / wanted, wrong };
}

const tuned = RELATED_FIXTURES.filter((fixture) => !fixture.held);
const held = RELATED_FIXTURES.filter((fixture) => fixture.held);

beforeEach(() => memoryLibraryAdapter.reset());

describe('quality, on a labelled library', () => {
  it('filters weak alternatives locally and falls back if the helper is unavailable', async () => {
    for (const id of ['source', 'one', 'two', 'three'])
      await add(id, 'Cellular respiration ' + id, 'Mitochondria generate energy');
    const original = await related('source');
    expect(original).toHaveLength(3);
    try {
      library.relatedSimilarity = async () => [0.95, 0.94, 0.88];
      expect(await related('source')).toEqual(original.slice(0, 2));
      library.relatedSimilarity = async () => [0.95, Number.NaN, 0.5];
      expect(await related('source')).toEqual(original);
      library.relatedSimilarity = async () => {
        throw new Error('unavailable');
      };
      expect(await related('source')).toEqual(original);
    } finally {
      delete library.relatedSimilarity;
    }
  });
  it('ignores repeated template text but still matches independently relevant titles', async () => {
    await add('source', 'Cellular respiration', 'ATP synthesis in mitochondria');
    for (const [id, title] of [
      ['one', 'Workshop'],
      ['two', 'Assignment'],
      ['three', 'Cellular respiration lab'],
    ] as const)
      await add(id, title, 'ATP synthesis in mitochondria');
    expect((await related('source')).map((row) => row.noteId)).toEqual(['three']);
  });

  it('finds what belongs together and little else', async () => {
    await seed();
    const result = await score(tuned);
    if (process.env.NB_RELATED) console.log('tuned', result, 'held', await score(held));
    expect(result.recall).toBeGreaterThanOrEqual(0.9);
    expect(result.precision).toBeGreaterThanOrEqual(0.85);
    // The only one it does not list is listed above it, as an unlinked mention.
    expect(result.wrong).toEqual(['magna-carta: —']);
  });

  it('does as well on notes that were never tuned against', async () => {
    await seed();
    const result = await score(held);
    expect(result.recall).toBeGreaterThanOrEqual(0.9);
    expect(result.precision).toBeGreaterThanOrEqual(0.85);
  });
});

describe('a library of 3,000 notes', () => {
  it('keeps what it found among notes that share a subject’s vocabulary', async () => {
    const before = await (async () => {
      await seed();
      return score(RELATED_FIXTURES);
    })();
    memoryLibraryAdapter.reset();
    await seed();
    // Not noise: words from real notes, shuffled into notes about nothing.
    const pool = RELATED_FIXTURES.flatMap(({ markdown }) => markdown.split(/\s+/));
    for (let index = 0; index < 3_000; index += 1) {
      const body = Array.from(
        { length: 14 },
        (_, at) => pool[(index * 7_919 + at * 104_729) % pool.length],
      );
      await add(`filler-${index}`, `Lecture ${index}`, body.join(' '));
    }
    const started = performance.now();
    // The memory adapter scans; SQLite does not. Four notes are enough to see.
    const some = ['photosynthesis', 'keynes', 'qpc', 'milgram'];
    const rows = await Promise.all(some.map(related));
    if (process.env.NB_RELATED) {
      console.log(before, rows, (performance.now() - started) / some.length);
    }
    rows.forEach((found, index) => {
      const fixture = RELATED_FIXTURES.find((entry) => entry.id === some[index])!;
      // Ahead of every filler, not merely among them.
      const first = found.slice(0, fixture.related.length).map((row) => row.noteId);
      expect(first.sort()).toEqual([...fixture.related].sort());
    });
  }, 60_000);
});

describe('what is left out', () => {
  const row = async () => (await related('one')).map((entry) => entry.noteId);
  const text = 'Glycolysis and the mitochondrion make pyruvate.';

  it('never shows what the tab already does, nor what is put away', async () => {
    await add('one', 'Respiration', `${text} See [[Linked|linked]].`);
    await add('linked', 'Linked', text);
    await add('back', 'Back', `${text} See [[Respiration|one]].`);
    await add('mention', 'Mention', `${text} From the Respiration lecture.`);
    await add('archived', 'Archived', text, { archived: true });
    await add('binned', 'Binned', text, { trashedAt: '2026-11-01T00:00:00.000Z' });
    await add('kept', 'Kept', text);
    expect(await row()).toEqual(['kept']);
  });

  it('leaves transcripts out, whole or appended', async () => {
    const said = (words: string): DocNode => ({
      type: 'paragraph',
      attrs: { audioAnchor: { recordingId: 'rec', offsetMs: 1_000 } },
      content: [{ type: 'text', text: words }],
    });
    const p = (words: string): DocNode => ({
      type: 'paragraph',
      content: [{ type: 'text', text: words }],
    });
    const heading: DocNode = {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Transcript' }],
    };
    await add('one', 'Respiration', text);
    const appended = {
      type: 'doc' as const,
      content: [p('Essay due Friday.'), heading, p('3:00 · English'), said(text)],
    };
    await memoryLibraryAdapter.upsertNote(
      createNote({
        id: 'appended',
        title: 'Seminar',
        doc: appended,
        plainText: flattenDoc(appended),
      }),
    );
    const whole = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Transcript of ' },
            { type: 'wikiLink', attrs: { title: 'Seminar', noteId: 'appended' } },
          ],
        },
        said(text),
      ],
    };
    await memoryLibraryAdapter.upsertNote(
      createNote({
        id: 'whole',
        title: 'Transcript — Seminar',
        doc: whole,
        plainText: flattenDoc(whole),
      }),
    );
    expect(await row()).toEqual([]);
    // And the appended one is about its essay, not about what was said.
    expect(keyTerms('Seminar', appended).map(({ text: word }) => word)).not.toContain(
      'Glycolysis',
    );
    expect(await related('whole')).toEqual([]);
  });

  it('shows nothing for an empty note, or one shared word', async () => {
    await add('one', 'Untitled', '');
    await add('other', 'Other', text);
    expect(await row()).toEqual([]);
    await add('one', 'Pyruvate', 'Ask about the exam.');
    expect(await row()).toEqual([]);
  });

  it('says why: the words, or the note in between', async () => {
    await add('one', 'Respiration', `${text} See [[Cells|hub]].`);
    await add('hub', 'Cells', 'An index. See [[Osmosis|osmosis]].');
    await add('osmosis', 'Osmosis', 'Water crosses a membrane.');
    await add('kept', 'Fermentation', 'Pyruvate without a mitochondrion.');
    expect(await related('one')).toEqual([
      expect.objectContaining({
        noteId: 'kept',
        via: null,
        terms: expect.arrayContaining(['mitochondrion', 'pyruvate']),
      }),
      expect.objectContaining({ noteId: 'osmosis', via: 'Cells', terms: [] }),
    ]);
  });

  it('reads a plural and an accent as the same word', async () => {
    await add('one', 'Théorèmes', 'Les théorèmes et les intégrales.');
    await add('kept', 'Autre', 'Un théorème, une intégrale.');
    expect(await row()).toEqual(['kept']);
  });
});
