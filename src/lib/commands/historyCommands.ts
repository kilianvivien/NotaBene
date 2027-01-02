import type { Kept, Restored, UndoRequest } from '@/lib/adapters/library/wire.generated';
import type { AgentRunRecord, Note } from '@/lib/schema';
import { library } from '@/lib/adapters';
import { SNAPSHOT_RETENTION_POLICIES } from '@/lib/history/retention';
import { withNoteWrites } from '@/lib/notes/writeQueue';
import { useEditorStore, syncEditorNote } from '@/lib/state/editorStore';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { closeAndDeselect } from './bulkCommands';
import { fail, ok, type CommandResult } from './types';

/** What an undo put back, and what it left as it is. */
interface Undone {
  restored: Restored;
  kept: Kept[];
}

/** Flush before taking the queue. An unsaved typing burst becomes the newest
 * entry and cannot be skipped by an undo of an earlier agent run. `body` gets
 * the open note when it is one of these, as the editor last saved it. */
async function withHistory<T>(
  ids: string[],
  body: (open: Note | null) => Promise<CommandResult<T>>,
): Promise<CommandResult<T>> {
  const editor = useEditorStore.getState();
  if (editor.note && ids.includes(editor.note.id)) await editor.flush();
  return withNoteWrites(ids, async (): Promise<CommandResult<T>> => {
    try {
      const current = useEditorStore.getState();
      const open = current.note && ids.includes(current.note.id) ? current.note : null;
      if (open && (current.conflict || !['idle', 'saved'].includes(current.saveState))) {
        return fail('conflict', 'Resolve the current edits before changing history.');
      }
      return await body(open);
    } catch (error) {
      return fail('storage_failed', String(error));
    }
  });
}

function prune(noteId: string) {
  const { snapshotRetention } = useSettingsStore.getState().settings;
  void library
    .pruneSnapshots(noteId, SNAPSHOT_RETENTION_POLICIES[snapshotRetention])
    .catch(() => {});
}

function move(noteId: string, redo: boolean): Promise<CommandResult<void>> {
  return withHistory([noteId], async (open) => {
    const note = open ?? (await library.getNote(noteId));
    if (!note) return fail('not_found', 'Note unavailable');
    const request: UndoRequest = {
      noteId,
      baseUpdatedAt: note.updatedAt,
      redo,
      runId: null,
    };
    const [result] = await library.moveHistory([request]);
    if (result?.kind === 'agentChange')
      return fail(
        'not_supported',
        'An agent made the last change to this note. Undo it from the agent run or from Versions.',
        { agentChange: true },
      );
    if (result?.kind === 'conflict')
      return fail('conflict', 'The note changed since this edit.');
    if (result?.kind === 'applied') {
      if (open) syncEditorNote(open, result.note);
      prune(noteId);
      await syncLibrary('notes').catch(() => {});
    }
    return ok(undefined);
  });
}

export function undoNoteCommand(noteId: string) {
  return move(noteId, false);
}
export function redoNoteCommand(noteId: string) {
  return move(noteId, true);
}

/** Take back everything an agent's run did, for the in-app agent and for the
 * student's own. The store decides and commits it in one transaction. This
 * keeps the editor in step, and answers with what was left as it is. */
export async function undoRunCommand(
  run: Pick<AgentRunRecord, 'id' | 'touchedNotes' | 'undoJournal'>,
): Promise<CommandResult<Undone>> {
  const { id, touchedNotes, undoJournal } = run;
  let trashed: string[] = [];
  const undone = await withHistory<Undone>(
    touchedNotes.map((note) => note.noteId),
    async (open) => {
      const result = await library.undoRun(
        id,
        { touchedNotes, undoJournal },
        open ? { [open.id]: open.updatedAt } : {},
      );
      if (result.kind === 'refused') {
        const undo = { why: result.why, notes: result.notes };
        return result.why === 'changed'
          ? fail('conflict', 'A note changed after this run.', { undo })
          : fail('not_found', 'The run version is no longer available.', { undo });
      }
      for (const note of result.notes) {
        if (open?.id === note.id) syncEditorNote(open, note);
      }
      result.moved.forEach(prune);
      trashed = result.trashed;
      return ok({ restored: result.restored, kept: result.kept });
    },
  );
  if (!undone.ok) return undone;
  // Closing saves through the same queue, so only once it is free.
  if (trashed.length) await closeAndDeselect(trashed);
  await syncLibrary('library').catch(() => {});
  return undone;
}
