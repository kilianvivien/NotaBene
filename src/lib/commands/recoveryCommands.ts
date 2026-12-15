import { library } from '@/lib/adapters';
import { SNAPSHOT_RETENTION_POLICIES } from '@/lib/history/retention';
import { withNoteWrite } from '@/lib/notes/writeQueue';
import type { Note, PendingRecovery } from '@/lib/schema';
import { syncEditorNote } from '@/lib/state/editorStore';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { useSettingsStore } from '@/lib/state/settingsStore';
import {
  cancelledIfRequested,
  fail,
  ok,
  USER,
  type CommandContext,
  type CommandResult,
} from './types';

// The prompt passes the version the student saw. Callers with only an id
// take a fresh offer before entering the same conditional write.
async function resolveOffer(input: string | PendingRecovery) {
  return typeof input === 'string'
    ? (await library.pendingRecoveries()).find((entry) => entry.noteId === input)
    : input;
}

export async function recoverJournalCommand(
  input: string | PendingRecovery,
  context: CommandContext = USER,
): Promise<CommandResult<Note>> {
  const id = typeof input === 'string' ? input : input.noteId;
  return withNoteWrite(id, async (): Promise<CommandResult<Note>> => {
    try {
      const offer = await resolveOffer(input);
      if (!offer) return fail('not_found', 'no recoverable edits');
      const previous = await library.getNote(id);
      const cancelled = cancelledIfRequested<Note>(context);
      if (cancelled) return cancelled;
      const updated = await library.recoverJournal(offer);
      if (!updated) return fail('conflict', 'the saved note or draft changed');
      if (previous) syncEditorNote(previous, updated);
      const retention = useSettingsStore.getState().settings.snapshotRetention;
      void library
        .pruneSnapshots(id, SNAPSHOT_RETENTION_POLICIES[retention])
        .catch(() => {});
      await syncLibrary('notes').catch(() => {});
      return ok(updated);
    } catch (error) {
      return fail('storage_failed', String(error));
    }
  });
}

export async function discardJournalCommand(
  input: string | PendingRecovery,
  context: CommandContext = USER,
): Promise<CommandResult<void>> {
  try {
    const offer = await resolveOffer(input);
    if (!offer) return fail('not_found', 'no recoverable edits');
    const cancelled = cancelledIfRequested<void>(context);
    if (cancelled) return cancelled;
    return (await library.discardJournal(offer))
      ? ok(undefined)
      : fail('conflict', 'the saved note or draft changed');
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

export type { PendingRecovery };
