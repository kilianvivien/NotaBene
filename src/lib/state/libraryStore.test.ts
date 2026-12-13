import { beforeEach, describe, expect, it } from 'vitest';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { createNote } from '@/lib/schema';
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
