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
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keyTerms } from './related';
import {
  createCourse,
  type LibraryGraph,
  type NoteMatch,
  type UnlinkedMention,
  type Backlink,
} from '@/lib/schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import { library } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { findRelatedForToolCommand } from '@/lib/commands/relatedCommands';
import { TOOL_HANDLERS } from '@/lib/mcp/toolHandlers';
import { flattenDoc } from '@/lib/notes/docText';
import { createNote } from '@/lib/schema';
import { RELATED_FIXTURES, type RelatedFixture } from './fixtures';
import { EXTRA } from './fixtures/extra';

async function seed(): Promise<void> {
  for (const { id, course, title, markdown } of RELATED_FIXTURES) {
    const doc = markdownToDoc(markdown);
    await memoryLibraryAdapter.upsertNote(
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

// Opt in with NB_RELATED_NATIVE=1. Keep ranking and the tool in TypeScript,
// but get the candidate order, graph, mentions and backlinks from SQLite.
it.skipIf(!process.env.NB_RELATED_NATIVE)(
  'measures find_related against 3,000 native rows',
  async () => {
    await seed();
    const data = await library.exportLibrary();
    data.courses = [...new Set(RELATED_FIXTURES.map((f) => f.course))].map((id) =>
      createCourse({ id, name: id }),
    );
    const terms = data.notes.map(
      (n) =>
        [
          n.id,
          keyTerms(n.title, n.doc)
            .map((t) => t.key)
            .join(' '),
        ] as const,
    );
    const pool = RELATED_FIXTURES.flatMap((f) => f.markdown.split(/\s+/));
    for (let i = 0; data.notes.length < 3000; i++) {
      const plainText = Array.from(
        { length: 14 },
        (_, at) => pool[(i * 7919 + at * 104729) % pool.length],
      ).join(' ');
      data.notes.push(
        createNote({
          id: 'filler-' + i,
          title: 'Lecture ' + i,
          plainText,
          doc: markdownToDoc(plainText),
        }),
      );
    }
    await library.importLibrary(data, 'replace');
    const root = mkdtempSync(join(tmpdir(), 'nb-related-'));
    try {
      writeFileSync(join(root, 'input.json'), JSON.stringify([data, terms]));
      execFileSync(
        'cargo',
        [
          'test',
          '-p',
          'notabene-store',
          '--lib',
          'related_native_reads',
          '--',
          '--ignored',
        ],
        {
          cwd: 'src-tauri',
          env: { ...process.env, NB_RELATED_DIR: root },
          stdio: 'inherit',
        },
      );
      const [graph, rows]: [
        LibraryGraph,
        Record<
          string,
          { hits: NoteMatch[]; mentions: UnlinkedMention[]; links: Backlink[] }
        >,
      ] = JSON.parse(readFileSync(join(root, 'reads.json'), 'utf8'));
      vi.spyOn(library, 'getGraph').mockResolvedValue(graph);
      vi.spyOn(library, 'listBacklinks').mockImplementation(
        async (id) => rows[id]?.links ?? [],
      );
      vi.spyOn(library, 'listUnlinkedMentions').mockImplementation(
        async (id) => rows[id]!.mentions,
      );
      vi.spyOn(library, 'searchNotes').mockImplementation(async (query) => {
        const id = terms.find(([, text]) => text === query.text)![0];
        return rows[id]!.hits.slice(0, query.limit);
      });
      const helper = process.env.NB_SIMILARITY_HELPER;
      if (helper)
        library.relatedSimilarity = async (texts) => {
          const scores = JSON.parse(
            execFileSync(helper, ['similarity'], {
              input: JSON.stringify(texts),
              encoding: 'utf8',
            }),
          ) as number[];
          if (process.env.NB_TRAIN_ONLY)
            process.stdout.write(
              JSON.stringify([
                texts[0]?.slice(0, 20),
                texts.slice(1).map((text, i) => [text.slice(0, 15), scores[i]]),
              ]) + '\n',
            );
          return scores;
        };
      for (const held of process.env.NB_TRAIN_ONLY ? [false] : [false, true]) {
        const result = await score(RELATED_FIXTURES.filter((f) => !!f.held === held));
        process.stdout.write(JSON.stringify({ held, ...result }) + '\n');
        expect(result.notes).toBeGreaterThan(0);
        if (held && helper) {
          expect(result.precision).toBeGreaterThanOrEqual(0.8);
          expect(result.recall).toBeGreaterThanOrEqual(0.9);
        }
      }
    } finally {
      delete library.relatedSimilarity;
      vi.restoreAllMocks();
      rmSync(root, { recursive: true, force: true });
    }
  },
  180000,
);

/**
 * What the two tools answer on the corpus, for the native reads in
 * `src-tauri/src/mcp/native/tests.rs` to match: every note's `find_related`,
 * the scoped forms, and `find_mentions`. Regenerate with
 * `NB_GENERATE_PARITY=1` after a deliberate change.
 */
it('records the tools’ answers for the native reads', async () => {
  // The instant the Rust test seeds with, so revision tokens agree.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T12:00:00.000Z'));
  try {
    await seed();
    for (const { noteId, title, courseId, doc } of EXTRA) {
      await memoryLibraryAdapter.upsertNote(
        createNote({ id: noteId, title, doc, plainText: flattenDoc(doc), courseId }),
      );
    }
  } finally {
    vi.useRealTimers();
  }
  const calls: [string, Record<string, unknown>][] = [
    ...RELATED_FIXTURES.map(({ id }): [string, Record<string, unknown>] => [
      'find_related',
      { noteId: id },
    ]),
    ['find_related', { noteId: 'transcript' }],
    ['find_related', { noteId: 'appended' }],
    ['find_related', { noteId: 'respiration', limit: 1 }],
    ['find_related', { noteId: 'respiration', courseId: 'biology' }],
    ['find_related', { noteId: 'respiration', noteIds: ['chemiosmosis'] }],
    ['find_mentions', {}],
    ['find_mentions', { noteIds: ['magna-carta'] }],
    ['find_mentions', { courseId: 'biology' }],
    ['find_mentions', { limit: 1 }],
  ];
  const answers = [];
  for (const [tool, args] of calls) {
    const result = await TOOL_HANDLERS[tool as 'find_related'](args, { source: 'agent' });
    answers.push({ tool, args, result: result.ok ? result.value : result });
  }
  const path = join(process.cwd(), 'src/lib/related/fixtures/tools.json');
  const text = `${JSON.stringify(answers, null, 1)}\n`;
  if (process.env.NB_GENERATE_PARITY) writeFileSync(path, text);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(text));
});
