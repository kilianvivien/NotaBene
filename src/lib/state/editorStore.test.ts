import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { undoNoteCommand, redoNoteCommand } from '@/lib/commands/historyCommands';
import { library, mcp } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import {
  createNoteCommand,
  updateNoteCommand,
  undoAgentTextCommand,
} from '@/lib/commands/noteCommands';
import { tagNotesCommand } from '@/lib/commands/bulkCommands';
import type { NoteDoc } from '@/lib/schema';
import * as perf from '@/lib/perf';
import {
  JOURNAL_MS,
  noteOpenStartedAt,
  reconcileOpenNote,
  useEditorStore,
  watchNotePaint,
} from './editorStore';
import { useUiStore } from './uiStore';
import { sameDoc } from '@/lib/notes/editorSteps';
import { executeToolHandler } from '@/lib/mcp/toolHandlers';

function docOf(text: string): NoteDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.restoreAllMocks();
  memoryLibraryAdapter.reset();
  useEditorStore.setState({
    note: null,
    saveState: 'idle',
    lastSavedAt: null,
    lastSnapshotAt: null,
    error: null,
    conflict: null,
  });
});

afterEach(async () => {
  await useEditorStore.getState().closeNote();
  vi.useRealTimers();
});

describe('editor synchronization with note commands', () => {
  it('keeps discrete title, typing and completion edits in one durable save', async () => {
    const note = memoryLibraryAdapter.seedNote({
      title: 'Initial',
      doc: docOf('Before'),
    });
    const editor = useEditorStore.getState();
    await editor.openNote(note.id);
    const save = vi.spyOn(library, 'saveSteps');
    editor.setTitle('Title');
    editor.applyDoc(docOf('Typed'));
    editor.breakHistory();
    editor.applyDoc(docOf('Typed suggestion'));
    await editor.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].checkpoints).toHaveLength(2);
    for (const [title, plainText] of [
      ['Title', 'Typed'],
      ['Title', 'Before'],
      ['Initial', 'Before'],
    ]) {
      expect((await undoNoteCommand(note.id)).ok).toBe(true);
      expect(await library.getNote(note.id)).toMatchObject({ title, plainText });
    }
    for (const plainText of ['Before', 'Typed', 'Typed suggestion']) {
      expect((await redoNoteCommand(note.id)).ok).toBe(true);
      expect(useEditorStore.getState().note).toMatchObject({ title: 'Title', plainText });
    }
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00.000Z'));
  });

  async function openFixture() {
    const created = await createNoteCommand({ title: 'Lecture', doc: docOf('first') });
    if (!created.ok) throw new Error(created.message);
    await useEditorStore.getState().openNote(created.value.id);
    vi.setSystemTime(new Date('2026-11-04T12:00:01.000Z'));
    return created.value;
  }

  it('measures a committed open once, after paint, even after a remount', async () => {
    const frames: Array<() => void> = [];
    vi.spyOn(perf, 'afterPaint').mockImplementation((callback) => {
      frames.push(callback);
    });
    const measure = vi.spyOn(perf, 'measureSince');
    const note = await openFixture();
    const start = noteOpenStartedAt();
    expect(start).not.toBeNull();
    expect(watchNotePaint('another')).toBeUndefined();
    const unmount = watchNotePaint(note.id);
    unmount?.();
    watchNotePaint(note.id);
    expect(frames).toHaveLength(2);
    measure.mockClear();
    frames[0]!();
    expect(measure).not.toHaveBeenCalled();
    frames[1]!();
    expect(measure).toHaveBeenCalledExactlyOnceWith('notabene-note-paint', start, {
      noteId: note.id,
    });
    expect(watchNotePaint(note.id)).toBeUndefined();
  });

  it('times a restored note from navigation without counting it as a switch', async () => {
    vi.spyOn(perf, 'afterPaint').mockImplementation((callback) => callback());
    const measure = vi.spyOn(perf, 'measureSince');
    const note = memoryLibraryAdapter.seedNote({ title: 'Remembered' });
    await useEditorStore.getState().openNote(note.id, { restoring: () => undefined });
    measure.mockClear();
    watchNotePaint(note.id);
    expect(measure).toHaveBeenCalledExactlyOnceWith('notabene-restore-paint', 0);
  });

  it('discards a frame when another note opens or the editor closes', async () => {
    const frames: Array<() => void> = [];
    vi.spyOn(perf, 'afterPaint').mockImplementation((callback) => {
      frames.push(callback);
    });
    const measure = vi.spyOn(perf, 'measureSince');
    const first = await openFixture();
    watchNotePaint(first.id);
    const next = memoryLibraryAdapter.seedNote({ title: 'Another' });
    await useEditorStore.getState().openNote(next.id);
    watchNotePaint(next.id);
    await useEditorStore.getState().closeNote();
    expect(frames).toHaveLength(2);
    measure.mockClear();
    for (const frame of frames) frame();
    expect(measure).not.toHaveBeenCalled();
  });

  it('cancels a slow open when the current note is selected again', async () => {
    const current = await openFixture();
    const started = noteOpenStartedAt();
    vi.advanceTimersByTime(10);
    const next = memoryLibraryAdapter.seedNote({ title: 'Another' });
    const entered = deferred(),
      gate = deferred();
    vi.spyOn(library, 'getNote').mockImplementationOnce(async () => {
      entered.resolve();
      await gate.promise;
      return next;
    });
    const slow = useEditorStore.getState().openNote(next.id);
    await entered.promise;
    await useEditorStore.getState().openNote(current.id, { keepCurrent: true });
    gate.resolve();
    await slow;
    expect(useEditorStore.getState().note?.id).toBe(current.id);
    expect(noteOpenStartedAt()).toBe(started);
  });

  it.each([
    { tagIds: ['exam'] },
    { pinned: true },
    { archived: true },
    { courseId: 'course-b', sectionId: 'week-2' },
  ])('can keep typing after changing metadata: %j', async (patch) => {
    const note = await openFixture();
    useEditorStore.getState().applyDoc(docOf('before tagging'));
    const result = await updateNoteCommand({ noteId: note.id, ...patch });
    expect(result.ok).toBe(true);

    vi.setSystemTime(new Date('2026-11-04T12:00:02.000Z'));
    useEditorStore.getState().applyDoc(docOf('after tagging'));
    await useEditorStore.getState().flush();

    expect(useEditorStore.getState().conflict).toBeNull();
    expect(useEditorStore.getState().saveState).toBe('saved');
    expect(await library.getNote(note.id)).toMatchObject({
      ...patch,
      doc: docOf('after tagging'),
    });
  });

  it('preserves typing and title edits made while a tag write is in flight', async () => {
    const note = await openFixture();
    const entered = deferred();
    const gate = deferred();
    const realUpsert = library.editNote.bind(library);
    vi.spyOn(library, 'editNote').mockImplementationOnce(async (...args) => {
      entered.resolve();
      await gate.promise;
      return realUpsert(...args);
    });

    const tagging = updateNoteCommand({ noteId: note.id, tagIds: ['exam'] });
    await entered.promise;
    useEditorStore.getState().applyDoc(docOf('typed while tagging'));
    useEditorStore.getState().setTitle('New title');
    const saving = useEditorStore.getState().flush();
    gate.resolve();
    expect((await tagging).ok).toBe(true);
    await saving;

    expect(useEditorStore.getState().conflict).toBeNull();
    expect(await library.getNote(note.id)).toMatchObject({
      tagIds: ['exam'],
      title: 'New title',
      doc: docOf('typed while tagging'),
    });
  });

  it('can keep typing after adding and removing tags through the note-list menu', async () => {
    const note = await openFixture();
    for (const mode of ['add', 'remove'] as const) {
      const result = await tagNotesCommand([note.id], 'exam', mode);
      expect(result.ok).toBe(true);
      vi.setSystemTime(new Date(Date.now() + 1_000));
      useEditorStore.getState().applyDoc(docOf(`after ${mode}`));
      await useEditorStore.getState().flush();

      expect(useEditorStore.getState().conflict).toBeNull();
      expect(await library.getNote(note.id)).toMatchObject({
        tagIds: mode === 'add' ? ['exam'] : [],
        doc: docOf(`after ${mode}`),
      });
    }
  });

  it('retains both copies when typing overlaps a content replacement', async () => {
    const note = await openFixture();
    const entered = deferred();
    const gate = deferred();
    const realUpsert = library.editNote.bind(library);
    vi.spyOn(library, 'editNote').mockImplementationOnce(async (...args) => {
      entered.resolve();
      await gate.promise;
      return realUpsert(...args);
    });

    const replacing = updateNoteCommand({ noteId: note.id, doc: docOf('replacement') });
    await entered.promise;
    useEditorStore.getState().applyDoc(docOf('typed during replacement'));
    gate.resolve();
    expect((await replacing).ok).toBe(true);

    expect(useEditorStore.getState().conflict).toMatchObject({
      mine: { doc: docOf('typed during replacement') },
      theirs: { doc: docOf('replacement') },
    });
  });

  it('synchronizes content commands for user and agent writes', async () => {
    const note = await openFixture();
    for (const source of ['user', 'agent'] as const) {
      vi.setSystemTime(new Date(Date.now() + 1_000));
      const result = await updateNoteCommand(
        { noteId: note.id, doc: docOf(source) },
        { source },
      );
      expect(result.ok).toBe(true);
      expect(useEditorStore.getState().note?.doc).toEqual(docOf(source));
      expect(useEditorStore.getState().conflict).toBeNull();
    }
  });

  it('still reports a genuine competing content write', async () => {
    const note = await openFixture();
    await memoryLibraryAdapter.upsertNote({
      ...note,
      doc: docOf('another writer'),
      updatedAt: new Date().toISOString(),
    });
    useEditorStore.getState().applyDoc(docOf('my edits'));
    await useEditorStore.getState().flush();

    expect(useEditorStore.getState().conflict).toMatchObject({
      mine: { doc: docOf('my edits') },
      theirs: { doc: docOf('another writer') },
    });
    expect((await library.getNote(note.id))?.doc).toEqual(docOf('another writer'));
    expect(await library.listSnapshots(note.id)).toHaveLength(0);

    const latest = {
      ...note,
      doc: docOf('third writer'),
      updatedAt: new Date(Date.now() + 1).toISOString(),
    };
    await memoryLibraryAdapter.upsertNote(latest);
    await expect(useEditorStore.getState().resolveConflict('mine')).rejects.toThrow();
    expect(useEditorStore.getState().conflict?.theirs.doc).toEqual(latest.doc);
    expect(await library.listSnapshots(note.id)).toHaveLength(0);
    await useEditorStore.getState().resolveConflict('mine');
    expect((await library.getNote(note.id))?.doc).toEqual(docOf('my edits'));
    const [version] = await library.listSnapshots(note.id);
    expect((await library.getSnapshot(version!.id))?.doc).toEqual(latest.doc);
  });
});

describe('the lease on the open note', () => {
  it('is taken before the note is read and given back on close', async () => {
    const note = memoryLibraryAdapter.seedNote({ title: 'Lecture', doc: docOf('first') });
    const order: string[] = [];
    vi.spyOn(mcp, 'setEditorLease').mockImplementation(async (id) => {
      order.push(`lease ${id}`);
    });
    const read = library.getNote.bind(library);
    vi.spyOn(library, 'getNote').mockImplementation(async (id) => {
      order.push(`read ${id}`);
      return read(id);
    });
    await useEditorStore.getState().openNote(note.id);
    await useEditorStore.getState().closeNote();
    expect(order).toEqual([`lease ${note.id}`, `read ${note.id}`, 'lease null']);
  });
});

describe('changes made to the open note outside the webview', () => {
  // A native MCP write commits in Rust; the editor hears of it only through
  // a library change and must not take a moved revision for a competing edit.
  async function openOutside() {
    const note = memoryLibraryAdapter.seedNote({ title: 'Lecture', doc: docOf('first') });
    await useEditorStore.getState().openNote(note.id);
    useUiStore.getState().selectNote(note.id);
    return (await library.getNote(note.id))!;
  }
  const later = () => new Date(Date.now() + 1_000).toISOString();

  it('saves typing over a tag an agent added since the note was read', async () => {
    const note = await openOutside();
    useEditorStore.getState().applyDoc(docOf('typed'));
    await memoryLibraryAdapter.upsertNote({
      ...note,
      tagIds: ['exam'],
      updatedAt: later(),
    });
    await useEditorStore.getState().flush();

    expect(useEditorStore.getState()).toMatchObject({
      conflict: null,
      saveState: 'saved',
    });
    expect(useEditorStore.getState().note?.tagIds).toEqual(['exam']);
    expect(await library.getNote(note.id)).toMatchObject({
      tagIds: ['exam'],
      doc: docOf('typed'),
    });
  });

  it('lets the crash journal adopt a tag added while the student types', async () => {
    vi.useFakeTimers();
    const note = await openOutside();
    useEditorStore.getState().applyDoc(docOf('typed'));
    await memoryLibraryAdapter.upsertNote({
      ...note,
      tagIds: ['exam'],
      updatedAt: later(),
    });
    await vi.advanceTimersByTimeAsync(JOURNAL_MS);

    expect(useEditorStore.getState().conflict).toBeNull();
    expect(useEditorStore.getState().note?.tagIds).toEqual(['exam']);
    await useEditorStore.getState().flush();
    expect(await library.getNote(note.id)).toMatchObject({
      tagIds: ['exam'],
      doc: docOf('typed'),
    });
  });

  it('adopts a course cascade without a revision bump and preserves typing', async () => {
    const note = memoryLibraryAdapter.seedNote({
      title: 'Lecture',
      courseId: 'math',
      sectionId: 'week',
      doc: docOf('first'),
    });
    await useEditorStore.getState().openNote(note.id);
    useEditorStore.getState().applyDoc(docOf('typing'));
    await memoryLibraryAdapter.deleteCourse('math');
    await reconcileOpenNote();
    expect(useEditorStore.getState().note).toMatchObject({
      courseId: null,
      sectionId: null,
      doc: docOf('typing'),
    });
    await useEditorStore.getState().flush();
    expect(await library.getNote(note.id)).toMatchObject({
      courseId: null,
      sectionId: null,
      doc: docOf('typing'),
    });
  });

  it('keeps the editor its own document when only metadata moved', async () => {
    const note = await openOutside();
    const shown = useEditorStore.getState().note!.doc;
    await memoryLibraryAdapter.upsertNote({
      ...note,
      doc: structuredClone(note.doc),
      pinned: true,
      updatedAt: later(),
    });
    await reconcileOpenNote();

    expect(useEditorStore.getState().note?.pinned).toBe(true);
    expect(useEditorStore.getState().note?.doc).toBe(shown);
  });

  it('adopts outside metadata on a library change and keeps unsaved typing', async () => {
    const note = await openOutside();
    useEditorStore.getState().applyDoc(docOf('typed'));
    await memoryLibraryAdapter.upsertNote({ ...note, pinned: true, updatedAt: later() });
    await reconcileOpenNote();

    expect(useEditorStore.getState().note).toMatchObject({
      pinned: true,
      doc: docOf('typed'),
    });
    expect(useEditorStore.getState().saveState).toBe('dirty');
    await useEditorStore.getState().flush();
    expect(await library.getNote(note.id)).toMatchObject({
      pinned: true,
      doc: docOf('typed'),
    });
  });

  it('writes the last words and closes a note an agent archived', async () => {
    const note = await openOutside();
    useEditorStore.getState().applyDoc(docOf('last words'));
    await memoryLibraryAdapter.upsertNote({
      ...note,
      archived: true,
      updatedAt: later(),
    });
    await reconcileOpenNote();

    expect(useEditorStore.getState().note).toBeNull();
    expect(useUiStore.getState().selectedNoteId).toBeNull();
    expect(await library.getNote(note.id)).toMatchObject({
      archived: true,
      doc: docOf('last words'),
    });
  });

  it('writes the last words and closes a note an agent moved to Trash', async () => {
    const note = await openOutside();
    useEditorStore.getState().applyDoc(docOf('last words'));
    await library.applyNoteSelection({
      kind: 'trash',
      ids: [note.id],
      trashed: true,
      bases: { [note.id]: note.updatedAt },
    });
    await reconcileOpenNote();

    expect(useEditorStore.getState().note).toBeNull();
    expect(await library.getNote(note.id)).toMatchObject({
      trashedAt: expect.any(String),
      doc: docOf('last words'),
    });
  });

  it('keeps the note open and asks when the text itself changed', async () => {
    const note = await openOutside();
    useEditorStore.getState().applyDoc(docOf('mine'));
    await memoryLibraryAdapter.upsertNote({
      ...note,
      doc: docOf('theirs'),
      trashedAt: later(),
      updatedAt: later(),
    });
    await reconcileOpenNote();

    expect(useEditorStore.getState().note?.id).toBe(note.id);
    expect(useEditorStore.getState().conflict).toMatchObject({
      mine: { doc: docOf('mine') },
      theirs: { doc: docOf('theirs') },
    });
  });
});

describe('editor autosave serialization', () => {
  it('journals and saves only a nested text change, then uses the acknowledged revision', async () => {
    vi.useFakeTimers();
    const paragraph = docOf('unchanged '.repeat(80)).content[0]!;
    const doc: NoteDoc = {
      type: 'doc',
      content: [
        ...Array.from({ length: 500 }, () => paragraph),
        { type: 'blockquote', content: docOf('A🙂B').content },
      ],
    };
    const note = memoryLibraryAdapter.seedNote({ doc });
    await useEditorStore.getState().openNote(note.id);
    const journal = vi.spyOn(library, 'journalSteps');
    const save = vi.spyOn(library, 'saveSteps');
    const next = {
      ...doc,
      content: [
        ...doc.content.slice(0, -1),
        { type: 'blockquote', content: docOf('A🙃B').content },
      ],
    };
    useEditorStore.getState().applyDoc(next);
    await vi.advanceTimersByTimeAsync(300);
    expect(journal).toHaveBeenCalledTimes(1);
    expect((await library.pendingRecoveries())[0]?.doc).toEqual(next);
    expect((await library.getNote(note.id))?.doc).toEqual(doc);
    await useEditorStore.getState().flush();
    const change = save.mock.calls[0]![0];
    expect(change).toEqual(journal.mock.calls[0]![0]);
    expect(change.steps).toEqual([
      { kind: 'text', path: [500, 0, 0], from: 1, to: 3, insert: '🙃' },
    ]);
    const receipt = await save.mock.results[0]!.value;
    expect(JSON.stringify([change, receipt]).length).toBeLessThan(500);
    expect(await library.pendingRecoveries()).toEqual([]);
    const stored = (await library.getNote(note.id))!;
    expect(stored.doc).toEqual(next);
    expect(useEditorStore.getState().note?.plainText).toEqual(stored.plainText);
    useEditorStore.getState().setTitle('Changed title');
    await useEditorStore.getState().flush();
    expect(save.mock.calls[1]![0]).toMatchObject({
      baseUpdatedAt: stored.updatedAt,
      steps: [],
      title: 'Changed title',
    });
    expect(await library.listSnapshots(note.id)).toHaveLength(1);
  });

  it('checkpoints continuous typing and shows conflicts before autosave', async () => {
    vi.useFakeTimers();
    const note = memoryLibraryAdapter.seedNote({ doc: docOf('base') });
    await useEditorStore.getState().openNote(note.id);
    for (const text of ['a', 'ab', 'abc']) {
      useEditorStore.getState().applyDoc(docOf(text));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect((await library.pendingRecoveries())[0]?.doc).toEqual(docOf('abc'));
    const other = memoryLibraryAdapter.seedNote({ title: 'elsewhere' });
    await memoryLibraryAdapter.upsertNote({
      ...note,
      doc: docOf('theirs'),
      updatedAt: new Date(Date.parse(note.updatedAt) + 1000).toISOString(),
    });
    useEditorStore.getState().applyDoc(docOf('abcd'));
    await vi.advanceTimersByTimeAsync(300);
    await useEditorStore.getState().openNote(other.id);
    expect(useEditorStore.getState().conflict).toMatchObject({
      mine: { doc: docOf('abcd') },
      theirs: { doc: docOf('theirs') },
    });
    expect(await library.pendingRecoveries()).toEqual([]);
    await useEditorStore.getState().resolveConflict('mine');
    expect((await library.getNote(note.id))?.doc).toEqual(docOf('abcd'));
  });

  it('rejects stale batches and invalid ranges without disturbing a newer journal', async () => {
    const note = memoryLibraryAdapter.seedNote({ doc: docOf('first') });
    const change = {
      noteId: note.id,
      baseUpdatedAt: note.updatedAt,
      title: 'first edit',
      steps: [],
    };
    const saved = await library.saveSteps(change, 'session');
    const fresh = { ...change, baseUpdatedAt: saved!.updatedAt, title: 'second edit' };
    expect(await library.journalSteps(fresh)).toBe(true);
    expect(await library.journalSteps(change)).toBe(false);
    expect(await library.saveSteps(change, 'auto')).toBeNull();
    await expect(
      library.saveSteps(
        {
          ...fresh,
          steps: [
            { kind: 'attrs', path: [], attrs: { target: 10 } },
            { kind: 'content', path: [0], from: 0, to: 50, insert: [] },
          ],
        },
        'auto',
      ),
    ).rejects.toThrow();
    expect((await library.pendingRecoveries())[0]?.title).toBe('second edit');
    expect((await library.getNote(note.id))?.doc).toEqual(note.doc);
    expect(await library.listSnapshots(note.id)).toHaveLength(1);
  });

  it('keeps and subsequently writes edits made while a save is in flight', async () => {
    const created = await createNoteCommand({ title: 'Race', doc: docOf('first') });
    if (!created.ok) throw new Error(created.message);
    await useEditorStore.getState().openNote(created.value.id);
    useEditorStore.getState().applyDoc(docOf('before save'));

    const gate = deferred();
    const realUpsert = library.saveSteps.bind(library);
    let writes = 0;
    vi.spyOn(library, 'saveSteps').mockImplementation(async (...args) => {
      writes += 1;
      if (writes === 1) await gate.promise;
      return realUpsert(...args);
    });

    const firstFlush = useEditorStore.getState().flush();
    await vi.waitFor(() => expect(writes).toBe(1));
    useEditorStore.getState().applyDoc(docOf('typed during save'));
    gate.resolve();
    await firstFlush;

    expect(useEditorStore.getState().note?.doc).toEqual(docOf('typed during save'));
    expect(useEditorStore.getState().saveState).toBe('dirty');

    await useEditorStore.getState().flush();
    expect((await library.getNote(created.value.id))?.doc).toEqual(
      docOf('typed during save'),
    );
  });

  it('does not let an in-flight save replace the note opened after it', async () => {
    const a = await createNoteCommand({ title: 'A', doc: docOf('A') });
    const b = await createNoteCommand({ title: 'B', doc: docOf('B') });
    if (!a.ok || !b.ok) throw new Error('failed to create fixtures');
    await useEditorStore.getState().openNote(a.value.id);
    useEditorStore.getState().applyDoc(docOf('A edited'));

    const gate = deferred();
    const realUpsert = library.saveSteps.bind(library);
    vi.spyOn(library, 'saveSteps').mockImplementationOnce(async (...args) => {
      await gate.promise;
      return realUpsert(...args);
    });

    const saving = useEditorStore.getState().flush();
    await vi.waitFor(() => expect(useEditorStore.getState().saveState).toBe('saving'));
    const opening = useEditorStore.getState().openNote(b.value.id);
    gate.resolve();
    await Promise.all([saving, opening]);

    expect(useEditorStore.getState().note?.id).toBe(b.value.id);
  });
});

describe('an agent writing in the note the student has open', () => {
  const AGENT = { source: 'agent' as const, agentName: 'test' };
  const paragraphs = (...texts: string[]): NoteDoc => ({
    type: 'doc',
    content: texts.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  });
  const texts = (doc: NoteDoc | undefined) =>
    doc?.content.map((block) => (block.content?.[0] as { text?: string })?.text);

  async function open(...lines: string[]) {
    const note = memoryLibraryAdapter.seedNote({
      title: 'Lecture',
      doc: paragraphs(...lines),
    });
    await useEditorStore.getState().openNote(note.id);
    return (await library.getNote(note.id))!;
  }
  async function typeAndSave(doc: NoteDoc) {
    useEditorStore.getState().applyDoc(doc);
    await useEditorStore.getState().flush();
  }
  const patch = (
    noteId: string,
    baseUpdatedAt: string,
    patches: {
      index: number;
      action: 'insert' | 'replace' | 'remove';
      markdown?: string;
    }[],
  ) => executeToolHandler('update_note', { noteId, baseUpdatedAt, patches }, AGENT);

  it('lands beside the student and keeps their untouched blocks as they are', async () => {
    const note = await open('One', 'Two', 'Three');
    const before = useEditorStore.getState().note!.doc.content;
    const result = await patch(note.id, note.updatedAt, [
      { index: 1, action: 'replace', markdown: 'Deux' },
    ]);
    expect(result.ok).toBe(true);
    const editor = useEditorStore.getState();
    expect(texts(editor.note?.doc)).toEqual(['One', 'Deux', 'Three']);
    expect(editor.saveState).toBe('saved');
    // Identity is what lets the editor leave those blocks and the caret alone.
    expect(editor.note!.doc.content[0]).toBe(before[0]);
    expect(editor.note!.doc.content[2]).toBe(before[2]);
    expect(texts((await library.getNote(note.id))?.doc)).toEqual([
      'One',
      'Deux',
      'Three',
    ]);
  });

  it('merges with what the student saved after the agent read the note', async () => {
    const note = await open('One', 'Two', 'Three');
    await typeAndSave(paragraphs('One', 'Mine', 'Two', 'Three'));
    const result = await patch(note.id, note.updatedAt, [
      { index: 2, action: 'replace', markdown: 'Trois' },
      { index: 3, action: 'insert', markdown: 'Agent' },
    ]);
    expect(result.ok).toBe(true);
    expect(texts(useEditorStore.getState().note?.doc)).toEqual([
      'One',
      'Mine',
      'Two',
      'Trois',
      'Agent',
    ]);
  });

  it('writes the student’s unsaved typing first, then merges', async () => {
    const note = await open('One', 'Two');
    useEditorStore.getState().applyDoc(paragraphs('One!', 'Two'));
    const result = await executeToolHandler(
      'update_note',
      { noteId: note.id, baseUpdatedAt: note.updatedAt, appendMarkdown: 'End' },
      AGENT,
    );
    expect(result.ok).toBe(true);
    expect(texts((await library.getNote(note.id))?.doc)).toEqual(['One!', 'Two', 'End']);
    expect(useEditorStore.getState().saveState).toBe('saved');
  });

  it('yields on a block the student changed, and writes nothing', async () => {
    const note = await open('One', 'Two', 'Three');
    await typeAndSave(paragraphs('One', 'Two, mine', 'Three'));
    const saved = (await library.getNote(note.id))!;
    const result = await patch(note.id, note.updatedAt, [
      { index: 1, action: 'replace', markdown: 'Deux' },
    ]);
    expect(result).toMatchObject({
      ok: false,
      code: 'conflict',
      details: { blocks: [1] },
    });
    expect(await library.getNote(note.id)).toEqual(saved);
    expect(useEditorStore.getState().conflict).toBeNull();
  });

  it('yields on a title the student changed', async () => {
    const note = await open('One');
    useEditorStore.getState().setTitle('My lecture');
    await useEditorStore.getState().flush();
    const result = await executeToolHandler(
      'update_note',
      { noteId: note.id, baseUpdatedAt: note.updatedAt, title: 'Agent title' },
      AGENT,
    );
    expect(result).toMatchObject({ ok: false, code: 'conflict' });
    expect(useEditorStore.getState().note?.title).toBe('My lecture');
  });

  it('holds what was saved, block for block, after a rich edit', async () => {
    const note = await open('One', 'Two');
    const result = await patch(note.id, note.updatedAt, [
      {
        index: 1,
        action: 'replace',
        markdown:
          '> [!note] Remember\n> continuity, see [[Limits|n2]]\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n$$x^2$$\n\n- [ ] task',
      },
    ]);
    expect(result.ok).toBe(true);
    const stored = (await library.getNote(note.id))!;
    expect(sameDoc(useEditorStore.getState().note!.doc, stored.doc)).toBe(true);
  });

  it('replaces the whole text only as the agent read it', async () => {
    const note = await open('One');
    await typeAndSave(paragraphs('One', 'Added'));
    const result = await executeToolHandler(
      'update_note',
      { noteId: note.id, baseUpdatedAt: note.updatedAt, markdown: 'Rewritten' },
      AGENT,
    );
    expect(result).toMatchObject({ ok: false, code: 'conflict' });
    expect(!result.ok && result.message).toMatch(/patch the blocks/);
    expect(texts(useEditorStore.getState().note?.doc)).toEqual(['One', 'Added']);
  });

  it('refuses a revision it never saw', async () => {
    const note = await open('One');
    const result = await patch(note.id, '2020-01-01T00:00:00.000Z', [
      { index: 0, action: 'remove' },
    ]);
    expect(result).toMatchObject({ ok: false, code: 'conflict' });
  });

  it('undoes just the agent replacement beside later typing', async () => {
    const note = await open('One', 'Two');
    await patch(note.id, note.updatedAt, [
      { index: 1, action: 'replace', markdown: 'Deux' },
    ]);
    const change = useEditorStore.getState().lastAgentChange!;
    expect(change).toMatchObject({ name: 'test', blocks: [1] });
    useEditorStore.getState().applyDoc(paragraphs('Mine', 'Deux'));
    expect(await undoAgentTextCommand(change)).toBe(true);
    expect(texts((await library.getNote(note.id))?.doc)).toEqual(['Mine', 'Two']);
    expect(useEditorStore.getState().lastAgentChange).toBeNull();
    expect(await undoAgentTextCommand(change)).toBe(false);
  });

  it('refuses to undo across student changes and clears notices on close', async () => {
    const note = await open('One', 'Two');
    await patch(note.id, note.updatedAt, [
      { index: 0, action: 'insert', markdown: 'Agent' },
    ]);
    const change = useEditorStore.getState().lastAgentChange!;
    await typeAndSave(paragraphs('Agent and me', 'One', 'Two'));
    expect(await undoAgentTextCommand(change)).toBe(false);
    expect(texts((await library.getNote(note.id))?.doc)).toEqual([
      'Agent and me',
      'One',
      'Two',
    ]);
    await useEditorStore.getState().closeNote();
    expect(useEditorStore.getState().lastAgentChange).toBeNull();
  });

  it('restores a deletion and title together without reverting filing', async () => {
    const note = await open('One', 'Two');
    const result = await executeToolHandler(
      'update_note',
      {
        noteId: note.id,
        baseUpdatedAt: note.updatedAt,
        title: 'Renamed',
        patches: [{ index: 0, action: 'remove' }],
      },
      AGENT,
    );
    expect(result.ok).toBe(true);
    const change = useEditorStore.getState().lastAgentChange!;
    await updateNoteCommand({ noteId: note.id, pinned: true });
    expect(await undoAgentTextCommand(change)).toBe(true);
    const restored = await library.getNote(note.id);
    expect(restored).toMatchObject({ title: 'Lecture', pinned: true });
    expect(texts(restored?.doc)).toEqual(['One', 'Two']);
  });

  it('leaves the agent’s change out of the student’s ⌘Z', async () => {
    const note = await open('One', 'Two');
    await typeAndSave(paragraphs('One', 'Two', 'Mine'));
    expect(
      (
        await patch(note.id, note.updatedAt, [
          { index: 0, action: 'replace', markdown: 'Un' },
        ])
      ).ok,
    ).toBe(true);
    expect(await undoNoteCommand(note.id)).toMatchObject({
      ok: false,
      details: { agentChange: true },
    });
    expect(texts(useEditorStore.getState().note?.doc)).toEqual(['Un', 'Two', 'Mine']);
  });
});
