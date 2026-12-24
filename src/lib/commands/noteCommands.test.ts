import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { library } from '@/lib/adapters';
import { useLibraryStore } from '@/lib/state/libraryStore';
import {
  createNoteCommand,
  createNotesCommand,
  emptyTrashCommand,
  reorderNotesCommand,
  restoreSnapshotCommand,
  searchNotesCommand,
  trashNoteCommand,
  updateNoteCommand,
} from './noteCommands';
import { createTaskCommand, trashTasksCommand } from './taskCommands';
import type { NoteDoc } from '@/lib/schema';

function docOf(text: string): NoteDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

beforeEach(() => {
  memoryLibraryAdapter.reset();
});

describe('searchNotesCommand', () => {
  it('shows text immediately, fills remaining slots and tolerates a missing model', async () => {
    await createNoteCommand({ doc: docOf('energy') });
    const [row] = await library.queryNotes({});
    if (!row) throw new Error('Missing text result');
    const text = vi.fn();
    const semantic = vi
      .fn()
      .mockResolvedValueOnce([
        { ...row, semanticBlock: 0 },
        { ...row, id: 'related', semanticBlock: 0 },
        { ...row, id: 'overflow', semanticBlock: 0 },
      ])
      .mockRejectedValueOnce(new Error('unavailable'));
    library.semanticNotes = semantic;
    try {
      const result = await searchNotesCommand('energy', 2, text);
      expect(text).toHaveBeenCalledBefore(semantic);
      expect(semantic).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'energy', limit: 1, pdfPages: true }),
        'palette',
      );
      expect(result.ok && result.value.map((n) => n.id)).toEqual([row.id, 'related']);
      const fallback = await searchNotesCommand('energy', 2);
      expect(fallback.ok && fallback.value.map((n) => n.id)).toEqual([row.id]);
    } finally {
      delete library.semanticNotes;
    }
  });

  it('uses the note-list syntax for title-bar and palette suggestions', async () => {
    await createNoteCommand({ doc: docOf('chain rule recap') });
    await createNoteCommand({ doc: docOf('chain rule proof') });
    await createNoteCommand({ doc: docOf('chain of reasoning about the rule') });
    await createNoteCommand({ doc: docOf('substitution examples') });

    const result = await searchNotesCommand('"chain rule" OR substitution -recap');
    if (!result.ok) throw new Error(result.message);
    expect(result.value.map(({ title }) => title).sort()).toEqual([
      'chain rule proof',
      'substitution examples',
    ]);
  });
});

describe('createNoteCommand', () => {
  it('derives a title from the body when none is given', async () => {
    const result = await createNoteCommand({ doc: docOf('Fourier series') });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.title).toBe('Fourier series');
  });

  it('recomputes plainText rather than trusting the caller', async () => {
    const result = await createNoteCommand({ doc: docOf('Green theorem') });
    if (!result.ok) throw new Error(result.message);
    expect(result.value.plainText).toBe('Green theorem');
  });

  it('rejects a malformed document without touching the store', async () => {
    // @ts-expect-error deliberately invalid document
    const result = await createNoteCommand({ doc: { type: 'not-a-doc' } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('invalid_input');
    expect(await library.queryNotes({})).toHaveLength(0);
  });
});

describe('updateNoteCommand', () => {
  it('snapshots the previous content before overwriting it', async () => {
    const created = await createNoteCommand({ doc: docOf('first draft') });
    if (!created.ok) throw new Error(created.message);

    await updateNoteCommand({ noteId: created.value.id, doc: docOf('second draft') });

    const snapshots = await library.listSnapshots(created.value.id);
    expect(snapshots).toHaveLength(1);
  });

  it('rejects a stale base even in one clock tick without creating phantom history', async () => {
    vi.useFakeTimers();
    try {
      const created = await createNoteCommand({ title: 'original', courseId: 'math' });
      if (!created.ok) throw new Error(created.message);
      const { id: noteId, updatedAt: baseUpdatedAt } = created.value;
      const saved = await updateNoteCommand(
        { noteId, baseUpdatedAt, courseId: null, title: undefined },
        { source: 'agent', agentRunId: 'run' },
      );
      if (!saved.ok) throw new Error(saved.message);
      expect(saved.value).toMatchObject({ title: 'original', courseId: null });
      expect(saved.value.updatedAt).not.toBe(baseUpdatedAt);
      expect(
        await updateNoteCommand({ noteId, baseUpdatedAt, title: 'stale' }),
      ).toMatchObject({ ok: false, code: 'conflict' });
      expect(await library.listSnapshots(noteId)).toMatchObject([
        { cause: 'agent', runId: 'run' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not snapshot a metadata-only change', async () => {
    const created = await createNoteCommand({ doc: docOf('draft') });
    if (!created.ok) throw new Error(created.message);

    await updateNoteCommand({ noteId: created.value.id, pinned: true });

    expect(await library.listSnapshots(created.value.id)).toHaveLength(0);
  });

  it('records an agent edit with its own cause, distinct from a user edit', async () => {
    const created = await createNoteCommand({ doc: docOf('lecture') });
    if (!created.ok) throw new Error(created.message);

    await updateNoteCommand(
      { noteId: created.value.id, doc: docOf('tidied lecture') },
      { source: 'agent', agentName: 'claude-code' },
    );

    const [snapshot] = await library.listSnapshots(created.value.id);
    expect(snapshot?.cause).toBe('agent');
  });

  it('reports a missing note instead of creating one', async () => {
    const result = await updateNoteCommand({ noteId: 'nope', title: 'x' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('not_found');
  });

  it('does not write noteId onto the stored note', async () => {
    const created = await createNoteCommand({ doc: docOf('a') });
    if (!created.ok) throw new Error(created.message);

    await updateNoteCommand({ noteId: created.value.id, title: 'b' });
    const stored = await library.getNote(created.value.id);
    expect(stored).not.toHaveProperty('noteId');
  });
});

describe('restoreSnapshotCommand', () => {
  it('restores forward: history is added to, never rewound', async () => {
    const created = await createNoteCommand({ doc: docOf('original') });
    if (!created.ok) throw new Error(created.message);

    await updateNoteCommand({ noteId: created.value.id, doc: docOf('replacement') });
    const [snapshot] = await library.listSnapshots(created.value.id);
    if (!snapshot) throw new Error('the update should have left a snapshot behind');

    const restored = await restoreSnapshotCommand(snapshot.id);
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.value.plainText).toBe('original');

    // The restore itself is undoable: the snapshot list only grew.
    expect((await library.listSnapshots(created.value.id)).length).toBeGreaterThan(1);
  });
});

describe('createNotesCommand', () => {
  /** Count refreshes of the note list, which is what a naive loop over the
   *  single-note command would re-run once per note. */
  function countRefreshes() {
    // Cleared on creation: the store swaps its state object on every write, so
    // the spy an earlier test installed can still be the function on the new
    // one, and Vitest 4's `spyOn` reuses an existing spy, calls included.
    const spy = vi.spyOn(useLibraryStore.getState(), 'refreshCurrentView');
    spy.mockClear();
    return spy;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes every note it was given', async () => {
    const result = await createNotesCommand([
      { title: 'One', doc: docOf('first') },
      { title: 'Two', doc: docOf('second') },
      { title: 'Three', doc: docOf('third') },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(3);
    expect(await library.countNotes({ scope: 'live' })).toBe(3);
  });

  it('refreshes the read caches once, not once per note', async () => {
    // The entire reason this command exists. Looping `createNoteCommand`
    // re-runs the note list's query — and every course, tag and count behind
    // it — for each note written.
    const refresh = countRefreshes();
    await createNotesCommand(
      Array.from({ length: 12 }, (_, index) => ({
        title: `Note ${index}`,
        doc: docOf(`body ${index}`),
      })),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('reports an invalid note by position, having written nothing', async () => {
    // "note 2 is invalid" is actionable in a 900-note vault import where
    // "invalid note input" is not — and the check runs before any write, so a
    // bad note in the middle does not leave half a library behind.
    const result = await createNotesCommand([
      { title: 'Fine', doc: docOf('ok') },
      { title: 'Also fine', doc: docOf('ok') },
      { title: 'Broken', doc: { type: 'not-a-doc' } as unknown as NoteDoc },
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('invalid_input');
    expect(result.message).toContain('at 2');
    expect(await library.countNotes({ scope: 'live' })).toBe(0);
  });

  it('rolls back a chunk that would overwrite an existing note', async () => {
    const first = await createNoteCommand({ title: 'Original' });
    if (!first.ok) throw new Error(first.message);
    const result = await createNotesCommand([
      { id: 'fresh', title: 'New' },
      { id: first.value.id, title: 'Collision' },
    ]);
    expect(result).toMatchObject({
      ok: false,
      code: 'storage_failed',
      details: { written: 0 },
    });
    expect(await library.getNote('fresh')).toBeNull();
    expect(await library.getNote(first.value.id)).toEqual(first.value);
  });

  it('chunks a large import rather than sending it as one payload', async () => {
    const createNotes = vi.spyOn(library, 'createNotes');
    await createNotesCommand(
      Array.from({ length: 601 }, (_, index) => ({
        title: `Note ${index}`,
        doc: docOf(`body ${index}`),
      })),
    );

    // 250 + 250 + 101, and still one refresh at the end.
    expect(createNotes).toHaveBeenCalledTimes(3);
    expect(createNotes.mock.calls[0]?.[0]).toHaveLength(250);
    expect(createNotes.mock.calls[2]?.[0]).toHaveLength(101);
    expect(await library.countNotes({ scope: 'live' })).toBe(601);
  });

  it('says how many notes landed when a write fails part-way', async () => {
    // A large import commits chunk by chunk, so "storage failed" alone leaves
    // someone unable to tell whether to retry it or clean up after it.
    const realCreate = library.createNotes.bind(library);
    const createNotes = vi.spyOn(library, 'createNotes');
    createNotes.mockImplementationOnce(realCreate);
    createNotes.mockImplementationOnce(async () => {
      throw new Error('disk full');
    });

    const result = await createNotesCommand(
      Array.from({ length: 400 }, (_, index) => ({
        title: `Note ${index}`,
        doc: docOf(`body ${index}`),
      })),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('storage_failed');
    expect(result.details).toMatchObject({ written: 250 });
  });

  it('writes nothing and refreshes nothing for an empty batch', async () => {
    const refresh = countRefreshes();
    const result = await createNotesCommand([]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('wiki title resolution', () => {
  /**
   * These pin the same three choices the SQLite query makes, asserted here
   * against the memory adapter. The Rust counterpart is
   * `click_resolution_and_the_backlink_index_agree_by_construction` in
   * `db/notes.rs`. Two adapters answering a link differently is a bug nobody
   * would find until a vault was already imported.
   */
  it('matches a title case-insensitively', async () => {
    const note = await createNoteCommand({ title: 'Damping', doc: docOf('body') });
    expect(note.ok).toBe(true);
    if (!note.ok) return;
    expect(await library.resolveWikiTitle('damping')).toBe(note.value.id);
    expect(await library.resolveWikiTitle('  DAMPING  ')).toBe(note.value.id);
  });

  it('answers null for a title nobody has, rather than throwing', async () => {
    expect(await library.resolveWikiTitle('Nothing')).toBeNull();
    expect(await library.resolveWikiTitle('   ')).toBeNull();
  });

  it('still resolves a trashed note, as the backlink index does', async () => {
    // Trash is recoverable and the index keeps its row either way. Filtering
    // here alone would make a link navigate somewhere the inspector does not
    // list — the disagreement the shared lookup exists to prevent.
    const note = await createNoteCommand({ title: 'Trashed', doc: docOf('body') });
    expect(note.ok).toBe(true);
    if (!note.ok) return;
    await trashNoteCommand(note.value.id);
    expect(await library.resolveWikiTitle('Trashed')).toBe(note.value.id);
  });
});

describe('emptyTrashCommand', () => {
  it('empties both halves of the bin, not just the notes', async () => {
    const note = await createNoteCommand({ title: 'Lecture 1' });
    if (!note.ok) throw new Error('note not created');
    await trashNoteCommand(note.value.id);

    const task = await createTaskCommand({ title: 'Hand in essay' });
    if (!task.ok) throw new Error('task not created');
    await trashTasksCommand([task.value.id]);

    const result = await emptyTrashCommand();

    expect(result.ok).toBe(true);
    // One note and one task: a count that only saw the notes would say 1.
    if (result.ok) expect(result.value).toBe(2);
    expect(await memoryLibraryAdapter.getNote(note.value.id)).toBeNull();
    expect(await memoryLibraryAdapter.getTask(task.value.id)).toBeNull();
    expect(useLibraryStore.getState().trashedTasks).toHaveLength(0);
  });
});

describe('reorderNotesCommand', () => {
  it('changes only the order and leaves pending recovery intact', async () => {
    const created = await createNotesCommand([
      { id: 'a', doc: docOf('saved') },
      { id: 'b' },
    ]);
    if (!created.ok) throw new Error(created.message);
    const original = created.value[0]!;
    await memoryLibraryAdapter.writeJournal({
      noteId: 'a',
      doc: docOf('unsaved'),
      title: 'Draft',
      writtenAt: new Date(Date.parse(original.updatedAt) + 60000).toISOString(),
    });
    expect(await reorderNotesCommand(['b', 'a'])).toMatchObject({ ok: true });
    expect(await library.getNote('a')).toEqual({ ...original, order: 1 });
    expect(await library.pendingRecoveries()).toHaveLength(1);
    expect(await reorderNotesCommand(['a', 'missing'])).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    expect(await library.getNote('a')).toEqual({ ...original, order: 1 });
  });
});
