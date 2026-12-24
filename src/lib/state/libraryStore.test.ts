import { watchSearchPaint } from '@/lib/perf';
import { useUiStore } from './uiStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { library } from '@/lib/adapters';
import type { NoteQuery } from '@/lib/adapters';
import { createNote, type Note, type NoteSummary } from '@/lib/schema';
import { useLibraryStore } from './libraryStore';

beforeEach(() => {
  memoryLibraryAdapter.reset();
  useLibraryStore.setState({
    notes: [],
    totalNotes: 0,
    loadingMore: false,
    lastQuery: { scope: 'live', sort: 'updated', limit: 200 },
  });
});

describe('note list paging', () => {
  it('adds semantic hits once after the last page and ignores stale responses', async () => {
    await memoryLibraryAdapter.upsertNotes(
      ['a', 'b'].map((id) => createNote({ id, title: 'Motion' })),
    );
    const list = useLibraryStore.getState();
    const [row] = await library.queryNotes({});
    if (!row) throw new Error('Missing text result');
    const hit = { ...row, id: 'extra', semanticBlock: 3 };
    let finish!: (rows: NoteSummary[]) => void;
    const pending = new Promise<NoteSummary[]>((resolve) => {
      finish = resolve;
    });
    const semantic = vi
      .fn()
      .mockResolvedValueOnce([hit, hit])
      .mockReturnValueOnce(pending);
    library.semanticNotes = semantic;
    try {
      await list.refreshNotes({ text: 'motion', limit: 1 }, false, {});
      expect(semantic).not.toHaveBeenCalled();
      await list.appendNotes();
      await vi.waitFor(() => expect(useLibraryStore.getState().totalNotes).toBe(3));
      expect(useLibraryStore.getState().notes.at(-1)).toEqual(hit);
      await list.refreshCurrentView();
      expect(semantic).toHaveBeenCalledTimes(2);
      await list.refreshNotes({ text: 'nothing' });
      finish([hit]);
      await pending;
      await Promise.resolve();
      expect(useLibraryStore.getState().notes).toEqual([]);
      expect(useLibraryStore.getState().totalNotes).toBe(0);
    } finally {
      delete library.semanticNotes;
    }
  });

  it('only times the matching results once, even when a query repeats', async () => {
    const list = useLibraryStore.getState();
    const search = useUiStore.getState().setSearchQuery;
    const query = { text: 'private search' };
    search(query.text);
    const first = useUiStore.getState().view;
    await list.refreshNotes(query, false, first);
    const old = useLibraryStore.getState().lastQuery;
    search(query.text);
    const second = useUiStore.getState().view;
    expect(watchSearchPaint(second, old)).toBeUndefined();
    await list.refreshNotes(query, false, second);
    const current = useLibraryStore.getState().lastQuery;
    performance.clearMeasures('notabene-search-paint');
    const cancel = watchSearchPaint(second, current);
    cancel?.();
    watchSearchPaint(second, current);
    await vi.waitFor(() => {
      expect(performance.getEntriesByName('notabene-search-paint')).toHaveLength(1);
    });
    expect(watchSearchPaint(second, current)).toBeUndefined();
    expect(JSON.stringify(current)).toBe(JSON.stringify({ ...query, offset: 0 }));
    search('');
  });

  it('does not revert a pending search when an autosave refreshes the list', async () => {
    const list = useLibraryStore.getState();
    await Promise.all([
      list.refreshNotes({ scope: 'live', text: 'energy' }),
      list.refreshCurrentView(),
    ]);
    expect(useLibraryStore.getState().lastQuery.text).toBe('energy');
  });

  it('keeps eight loaded pages after a refresh and resets the page size on navigation', async () => {
    const notes = Array.from({ length: 1500 }, (_, i) =>
      createNote({ id: 'year-' + i, title: 'Lecture ' + i }),
    );
    await memoryLibraryAdapter.upsertNotes(notes);
    const list = useLibraryStore.getState();
    await list.refreshNotes({ scope: 'live', limit: 200 });
    for (let i = 0; i < 7; i++) await list.appendNotes();
    await list.refreshCurrentView();
    expect(new Set(useLibraryStore.getState().notes.map((note) => note.id)).size).toBe(
      1500,
    );
    expect(useLibraryStore.getState().lastQuery.limit).toBe(200);
    await list.refreshNotes({ scope: 'live', limit: 200 });
    expect(useLibraryStore.getState().notes).toHaveLength(200);
  });

  it('reports the full count and appends beyond the first 200-note page', async () => {
    for (let index = 0; index < 205; index += 1) {
      await memoryLibraryAdapter.upsertNote(
        createNote({
          id: `note-${String(index).padStart(3, '0')}`,
          title: `Note ${index}`,
          updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        }),
      );
    }

    await useLibraryStore.getState().refreshNotes({
      scope: 'live',
      sort: 'updated',
      limit: 200,
    });
    expect(useLibraryStore.getState().notes).toHaveLength(200);
    expect(useLibraryStore.getState().totalNotes).toBe(205);

    await useLibraryStore.getState().appendNotes();
    expect(useLibraryStore.getState().notes).toHaveLength(205);
    expect(new Set(useLibraryStore.getState().notes.map((note) => note.id)).size).toBe(
      205,
    );
  });
});

describe('showSavedNote', () => {
  const row = (id: string, updatedAt: string, over: Partial<NoteSummary> = {}) => {
    const { doc: _doc, plainText: _text, ...rest } = createNote({ id, title: id });
    return { ...rest, snippet: 'old', updatedAt, ...over };
  };
  const edited = (id: string, over: Partial<Note> = {}) =>
    createNote({
      id,
      title: id,
      plainText: 'new words',
      updatedAt: '2026-01-09T00:00:00.000Z',
      ...over,
    });
  const page = (notes: NoteSummary[], lastQuery: NoteQuery, totalNotes = notes.length) =>
    useLibraryStore.setState({ notes, lastQuery, totalNotes });
  const ids = () => useLibraryStore.getState().notes.map((note) => note.id);
  const show = (note: Note) => useLibraryStore.getState().showSavedNote(note);

  it('moves the note to the head of its half of the list', () => {
    page(
      [
        row('pin', '2026-01-01T00:00:00.000Z', { pinned: true }),
        row('a', '2026-01-03T00:00:00.000Z'),
        row('b', '2026-01-02T00:00:00.000Z'),
      ],
      { sort: 'updated' },
    );
    expect(show(edited('b'))).toBe(true);
    expect(ids()).toEqual(['pin', 'b', 'a']);
    expect(useLibraryStore.getState().notes[1]).toMatchObject({
      snippet: 'new words',
      updatedAt: '2026-01-09T00:00:00.000Z',
    });
  });

  it('leaves the order to SQLite when a later date or a new title decides it', () => {
    page([row('a', '2027-01-01T00:00:00.000Z'), row('b', '2026-01-02T00:00:00.000Z')], {
      sort: 'updated',
    });
    expect(show(edited('b'))).toBe(false);
    page([row('a', '2026-01-01T00:00:00.000Z')], { sort: 'title' });
    expect(show(edited('a'))).toBe(true);
    expect(show(edited('a', { title: 'z' }))).toBe(false);
  });

  it('re-reads whenever the text decides what is listed', () => {
    const notes = [row('a', '2026-01-01T00:00:00.000Z')];
    page(notes, { text: 'old' });
    expect(show(edited('a'))).toBe(false);
    page(notes, { has: ['table'] });
    expect(show(edited('a'))).toBe(false);
  });

  it('knows an absent note from one below the loaded pages', () => {
    const notes = [row('a', '2026-01-01T00:00:00.000Z')];
    page(notes, { sort: 'updated' });
    expect(show(edited('gone'))).toBe(true);
    page(notes, { sort: 'updated' }, 300);
    expect(show(edited('gone'))).toBe(false);
    page(notes, { sort: 'updated', courseId: 'maths' }, 300);
    expect(show(edited('gone', { courseId: 'history' }))).toBe(true);
    expect(ids()).toEqual(['a']);
  });
});
