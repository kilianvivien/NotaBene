import { expect, it, vi } from 'vitest';
import { library } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import type { LibraryChange } from '@/lib/adapters/library/wire.generated';
import { createCourse, createNote } from '@/lib/schema';
import { watchLibraryChanges } from './libraryChanges';
import { useLibraryStore } from './libraryStore';
import { useUiStore } from './uiStore';

it('shows what an agent filed or trashed at once, and no longer as selected', async () => {
  const at = { createdAt: '2026-12-01T10:00:00.000Z' };
  const ids = ['a1', 'a2', 'a3', 'a4'];
  const row = (id: string, rest = {}) =>
    createNote({ id, title: id, courseId: 'agent-c', ...rest });
  await memoryLibraryAdapter.upsertCourse(
    createCourse({ id: 'agent-c', name: 'Physics', ...at }),
  );
  await memoryLibraryAdapter.upsertNotes(ids.map((id) => row(id)));
  let send!: (change: LibraryChange) => void;
  library.watchChanges = async (handler) => {
    send = handler;
    return () => {};
  };
  const stop = await watchLibraryChanges();
  const state = useLibraryStore.getState();
  await state.refreshNotes({ courseId: 'agent-c', scope: 'live' });
  useUiStore.getState().setMultiSelection(['a1', 'a2', 'a3']);

  // Written behind the window's back, as the server does for any agent.
  const section = { id: 'agent-s', courseId: 'agent-c', name: 'Week 1', order: 0 };
  await memoryLibraryAdapter.upsertSection(section);
  await memoryLibraryAdapter.upsertNotes([
    row('a1', { trashedAt: at.createdAt }),
    row('a4', { courseId: null }),
  ]);
  send({ sections: 'agent-c' });
  send('notes');
  await vi.waitFor(() =>
    expect(useUiStore.getState().multiSelection).toEqual(['a2', 'a3']),
  );
  const now = useLibraryStore.getState();
  expect(now.notes.map((note) => note.id).sort()).toEqual(['a2', 'a3']);
  expect(now.sections['agent-c']).toMatchObject([{ name: 'Week 1' }]);

  await state.refreshNotes({ scope: 'trashed' });
  expect(useLibraryStore.getState().notes.map((note) => note.id)).toContain('a1');
  stop();
  delete library.watchChanges;
});
