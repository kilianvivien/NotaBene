import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memoryLibraryAdapter as library } from '@/lib/adapters/library/memoryLibraryAdapter';
import type { NoteQuery } from '@/lib/adapters';
import { useEditorStore } from './editorStore';
import { useLibraryStore } from './libraryStore';

const old = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
const paragraph = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

beforeEach(async () => {
  library.reset();
  useEditorStore.setState({ note: null, saveState: 'idle', conflict: null });
  for (const [id, day, extra] of [
    ['a', 1, {}],
    ['b', 2, { courseId: 'physics' }],
    ['c', 3, {}],
    ['pinned', 4, { pinned: true }],
  ] as const)
    library.seedNote({
      id,
      title: `Note ${id}`,
      doc: { type: 'doc', content: [paragraph(id)] },
      plainText: id,
      createdAt: old(day),
      updatedAt: old(day),
      order: day,
      ...extra,
    });
});
afterEach(async () => {
  await useEditorStore.getState().closeNote();
  vi.restoreAllMocks();
});

async function show(query: NoteQuery) {
  await useLibraryStore.getState().refreshNotes(query);
  await useEditorStore.getState().openNote('a');
  return {
    query: vi.spyOn(library, 'queryNotes'),
    count: vi.spyOn(library, 'countNotes'),
    links: vi.spyOn(library, 'listTaskNoteLinks'),
    note: vi.spyOn(library, 'getNote'),
    prune: vi.spyOn(library, 'pruneSnapshots'),
  };
}

async function save(...content: unknown[]) {
  useEditorStore.getState().applyDoc({ type: 'doc', content } as never);
  await useEditorStore.getState().flush();
  expect(useEditorStore.getState().saveState).toBe('saved');
}

it.each<NoteQuery['sort']>(['updated', 'created', 'title', 'manual'])(
  'leaves the list as a new query would, sorted by %s, without one',
  async (sort) => {
    const reads = await show({ scope: 'live', sort });
    await save(paragraph('🦊 first words '.repeat(40)), paragraph('end'));
    await save(paragraph('second'));
    expect(reads.query).not.toHaveBeenCalled();
    expect(reads.count).not.toHaveBeenCalled();
    expect(reads.links).not.toHaveBeenCalled();
    expect(reads.note).not.toHaveBeenCalled();
    // The first save of a session keeps a version, the next does not.
    expect(reads.prune).toHaveBeenCalledTimes(1);
    const shown = useLibraryStore.getState().notes;
    expect(shown).toEqual(await library.queryNotes({ scope: 'live', sort }));
    expect(shown.find((row) => row.id === 'a')?.snippet).toBe('second');
  },
);

it('asks again when a title sorts elsewhere or the view is a search', async () => {
  const byTitle = await show({ scope: 'live', sort: 'title' });
  useEditorStore.getState().setTitle('Zoology');
  await useEditorStore.getState().flush();
  expect(byTitle.query).toHaveBeenCalledTimes(1);
  expect(useLibraryStore.getState().notes.at(-1)?.id).toBe('a');

  await useLibraryStore.getState().refreshNotes({ scope: 'live', text: 'second' });
  byTitle.query.mockClear();
  await save(paragraph('second'));
  expect(byTitle.query).toHaveBeenCalledTimes(1);
  expect(useLibraryStore.getState().notes.map((row) => row.id)).toEqual(['a']);
});

it('asks once for a note the view does not list', async () => {
  const reads = await show({ scope: 'live', courseId: 'physics' });
  await save(paragraph('one'));
  await save(paragraph('two'));
  await save(paragraph('three'));
  expect(reads.query).toHaveBeenCalledTimes(1);
  expect(useLibraryStore.getState().notes.map((row) => row.id)).toEqual(['b']);
});

it('lists a note again when its first table is what the view filters on', async () => {
  const reads = await show({ scope: 'live', has: ['table'] });
  await save(paragraph('no table'));
  reads.query.mockClear();
  await save(paragraph('a table'), { type: 'table', content: [] });
  expect(reads.query).toHaveBeenCalledTimes(1);
  expect(useLibraryStore.getState().notes.map((row) => row.id)).toEqual(['a']);
});

it('reads the task links only when a task chip came or went', async () => {
  const reads = await show({ scope: 'live' });
  const chip = { type: 'taskRef', attrs: { taskId: 't', label: 'Read' } };
  await save({ type: 'paragraph', content: [chip] });
  expect(reads.links).toHaveBeenCalledTimes(1);
  await save({ type: 'paragraph', content: [chip, { type: 'text', text: ' today' }] });
  expect(reads.links).toHaveBeenCalledTimes(1);
});

it('does not let a list asked for before the save undo it', async () => {
  const reads = await show({ scope: 'live' });
  const stale = await library.queryNotes({ scope: 'live' });
  let answer!: (rows: typeof stale) => void;
  reads.query.mockImplementationOnce(() => new Promise((done) => (answer = done)));
  const slow = useLibraryStore.getState().refreshCurrentView();
  await save(paragraph('newer'));
  answer(stale);
  await slow;
  expect(useLibraryStore.getState().notes.find((row) => row.id === 'a')?.snippet).toBe(
    'newer',
  );
});
