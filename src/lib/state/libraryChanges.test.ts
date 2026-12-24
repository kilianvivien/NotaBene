import { afterEach, expect, it, vi } from 'vitest';
import { createNote, createTask } from '@/lib/schema';
import { library } from '@/lib/adapters';
import type { LibraryChange } from '@/lib/adapters/library/wire.generated';
import { useAttachmentStore } from './attachmentStore';
import { useLibraryStore } from './libraryStore';
import { noteSaved, syncLibrary, watchLibraryChanges } from './libraryChanges';

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  delete library.watchChanges;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function subscribe() {
  vi.useFakeTimers();
  let send!: (event: LibraryChange) => void;
  library.watchChanges = async (handler) => {
    send = handler;
    return () => {};
  };
  stop = await watchLibraryChanges();
  return send;
}

it('coalesces task commits and leaves note pages alone', async () => {
  const send = await subscribe();
  const state = useLibraryStore.getState();
  const tasks = vi.spyOn(state, 'refreshTasks').mockResolvedValue();
  const notes = vi.spyOn(state, 'refreshCurrentView').mockResolvedValue();
  send('tasks');
  send('taskLinks');
  send('tasks');
  await syncLibrary('tasks');
  await vi.runAllTimersAsync();
  expect(tasks).toHaveBeenCalledTimes(1);
  expect(notes).not.toHaveBeenCalled();
});

it('refreshes PDF searches after a burst and cancels pending work on shutdown', async () => {
  const send = await subscribe();
  useLibraryStore.setState({ lastQuery: { pdfPages: true, text: 'math' } });
  const refresh = vi
    .spyOn(useLibraryStore.getState(), 'refreshCurrentView')
    .mockResolvedValue();
  send('pdfIndex');
  send('pdfIndex');
  await vi.advanceTimersByTimeAsync(250);
  expect(refresh).toHaveBeenCalledTimes(1);
  const before = useAttachmentStore.getState().revision;
  send('attachments');
  stop?.();
  stop = undefined;
  await vi.runAllTimersAsync();
  expect(useAttachmentStore.getState().revision).toBe(before);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('patches an edited task once without reloading the other lists', async () => {
  const send = await subscribe();
  const task = createTask({ title: 'Original' });
  const other = createTask({ title: 'Unchanged' });
  useLibraryStore.setState({ tasks: [task, other] });
  const read = vi
    .spyOn(library, 'getTask')
    .mockResolvedValue({ ...task, title: 'Revised' });
  const full = vi.spyOn(useLibraryStore.getState(), 'refreshTasks').mockResolvedValue();
  send({ taskUpdated: task.id });
  await syncLibrary({ taskUpdated: task.id });
  expect(read).toHaveBeenCalledTimes(1);
  expect(full).not.toHaveBeenCalled();
  expect(useLibraryStore.getState().tasks[0]?.title).toBe('Revised');
  expect(useLibraryStore.getState().tasks[1]).toBe(other);
});

it('deduplicates changes to one course’s sections', async () => {
  const send = await subscribe();
  const sections = vi
    .spyOn(useLibraryStore.getState(), 'refreshSections')
    .mockResolvedValue();
  send({ sections: 'one' });
  send({ sections: 'one' });
  await vi.runAllTimersAsync();
  expect(sections.mock.calls).toEqual([['one']]);
});

it('drains queued note changes on native MCP success without replay or a delayed second read', async () => {
  const { mcp } = await import('@/lib/adapters');
  const { startAgentBridge } = await import('@/lib/mcp/agentBridge');
  const send = await subscribe();
  const refresh = vi
    .spyOn(useLibraryStore.getState(), 'refreshCurrentView')
    .mockResolvedValue();
  const respond = vi.spyOn(mcp, 'respond');
  vi.spyOn(mcp, 'onRequest').mockImplementation(async (receive) => {
    const request = { id: 'a', method: 'update_note', args: { noteId: 'n' } };
    send('pdfIndex');
    send('notes');
    receive({ ...request, nativeOutcome: { ok: false } });
    expect(refresh).not.toHaveBeenCalled();
    receive({ ...request, id: 'b', nativeOutcome: { ok: true } });
    expect(refresh).toHaveBeenCalledOnce();
    return () => {};
  });
  const unsubscribe = await startAgentBridge();
  await syncLibrary();
  await vi.runAllTimersAsync();
  expect(refresh).toHaveBeenCalledOnce();
  expect(respond).not.toHaveBeenCalled();
  unsubscribe();
});

it('does not delay edits behind PDF indexing', async () => {
  const send = await subscribe();
  const refresh = vi
    .spyOn(useLibraryStore.getState(), 'refreshCurrentView')
    .mockResolvedValue();
  send('pdfIndex');
  send('notes');
  await vi.advanceTimersByTimeAsync(32);
  expect(refresh).toHaveBeenCalledOnce();
  await vi.runAllTimersAsync();
  expect(refresh).toHaveBeenCalledOnce();
});

it('invalidates templates and in-flight sections when a course disappears', async () => {
  const state = useLibraryStore.getState();
  const templates = vi.spyOn(state, 'refreshTemplates').mockResolvedValue();
  let resolve!: (rows: Awaited<ReturnType<typeof library.listSections>>) => void;
  vi.spyOn(library, 'listSections')
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValue([]);
  const old = state.refreshSections('gone');
  await syncLibrary('courseDeleted');
  resolve([{ id: 'past', courseId: 'gone', name: 'Old', order: 0 }]);
  await old;
  expect(useLibraryStore.getState().sections.gone).toEqual([]);
  expect(templates).toHaveBeenCalledOnce();
});

it('leaves the caches alone when the editor announces its own save', async () => {
  const send = await subscribe();
  const state = useLibraryStore.getState();
  const view = vi.spyOn(state, 'refreshCurrentView').mockResolvedValue();
  const links = vi.spyOn(state, 'refreshTaskLinks').mockResolvedValue();
  const read = vi.spyOn(library, 'getNote');
  send({ noteEdited: 'n' });
  await vi.runAllTimersAsync();
  expect(view).not.toHaveBeenCalled();
  expect(links).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();

  const note = createNote({ id: 'n' });
  useLibraryStore.setState({ notes: [], totalNotes: 0, lastQuery: { sort: 'updated' } });
  await noteSaved(note, true);
  expect(view).not.toHaveBeenCalled();
  expect(links).toHaveBeenCalledOnce();
  useLibraryStore.setState({ lastQuery: { text: 'word' } });
  await noteSaved(note, false);
  expect(view).toHaveBeenCalledOnce();
  expect(links).toHaveBeenCalledOnce();
});
