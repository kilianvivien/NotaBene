import type { UndoRequest } from '@/lib/adapters/library/wire.generated';
import type { AgentRunRecord } from '@/lib/schema';
import { library } from '@/lib/adapters';
import { SNAPSHOT_RETENTION_POLICIES } from '@/lib/history/retention';
import { withNoteWrites } from '@/lib/notes/writeQueue';
import { useEditorStore, syncEditorNote } from '@/lib/state/editorStore';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { fail, ok, type CommandResult } from './types';

interface Movement {
  changed: string[];
}

/** Flush before taking the queue. An unsaved typing burst becomes the
 * newest entry and cannot be skipped by an undo of an earlier agent run. */
async function move(
  ids: string[],
  redo: boolean,
  run?: AgentRunRecord,
): Promise<CommandResult<Movement>> {
  const editor = useEditorStore.getState();
  if (editor.note && ids.includes(editor.note.id)) await editor.flush();
  return withNoteWrites(ids, async (): Promise<CommandResult<Movement>> => {
    try {
      const current = useEditorStore.getState();
      const open = current.note && ids.includes(current.note.id) ? current.note : null;
      if (open && (current.conflict || !['idle', 'saved'].includes(current.saveState))) {
        return fail('conflict', 'Resolve the current edits before changing history.');
      }
      const requests: UndoRequest[] = [];
      for (const noteId of ids) {
        const note = open?.id === noteId ? open : await library.getNote(noteId);
        if (!note) return fail('not_found', 'Note unavailable');
        requests.push({
          noteId,
          baseUpdatedAt: note.updatedAt,
          redo,
          runId: run?.id ?? null,
        });
      }
      let results = await library.moveHistory(requests);
      const first = results[0];
      if (run && first?.kind === 'needsSnapshots') {
        // Nothing moved. Retry the entire group with the original versions
        // only for notes evicted from the session or opened after restart.
        for (const id of first.noteIds) {
          const touched = run.touchedNotes.find((t) => t.noteId === id);
          const request = requests.find((r) => r.noteId === id);
          if (!request || !touched?.snapshotId)
            return fail('not_found', 'Missing run version');
          const snapshot = await library.getSnapshot(touched.snapshotId);
          if (!snapshot || snapshot.noteId !== id || snapshot.runId !== run.id)
            return fail('not_found', 'The run version is no longer available.');
          const last =
            touched.updatedAt ??
            (await library.listSnapshots(id)).find((s) => s.runId === run.id)?.createdAt;
          if (last !== request.baseUpdatedAt)
            return fail('conflict', 'The note changed after this run.');
          const metadata = run.undoJournal.notesBefore.find((n) => n.noteId === id);
          request.fallback = {
            title: snapshot.title,
            doc: snapshot.doc,
            courseId: metadata?.courseId,
            sectionId: metadata?.sectionId,
            tagIds: metadata?.tagIds,
            pinned: metadata?.pinned,
            archived: metadata?.archived,
          };
        }
        results = await library.moveHistory(requests);
      }
      if (results.some((result) => result.kind === 'agentChange'))
        return fail(
          'not_supported',
          'An agent made the last change to this note. Undo it from the agent run or from Versions.',
          { agentChange: true },
        );
      if (
        results.some(
          (result) => result.kind === 'conflict' || result.kind === 'needsSnapshots',
        )
      )
        return fail('conflict', 'The note changed since this edit.');
      const changed: string[] = [];

      const policy =
        SNAPSHOT_RETENTION_POLICIES[
          useSettingsStore.getState().settings.snapshotRetention
        ];
      for (const result of results) {
        if (result.kind !== 'applied') continue;
        const { note } = result;
        changed.push(note.id);
        if (open?.id === note.id) syncEditorNote(open, note);
        void library.pruneSnapshots(note.id, policy).catch(() => {});
      }
      if (changed.length) await syncLibrary('notes').catch(() => {});
      return ok({ changed });
    } catch (error) {
      return fail('storage_failed', String(error));
    }
  });
}

export function undoNoteCommand(noteId: string) {
  return move([noteId], false);
}
export function redoNoteCommand(noteId: string) {
  return move([noteId], true);
}

/** Run cleanup (created entities, tasks and Trash) stays in agentCommands.
 * Only notes whose session history has expired need the durable snapshot. */
export function undoRunNotes(run: AgentRunRecord) {
  const ids = run.touchedNotes
    .filter((t) => !t.created && t.snapshotId)
    .map((t) => t.noteId);
  return move(ids, false, run);
}
