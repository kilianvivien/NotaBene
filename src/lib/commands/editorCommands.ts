import { library } from '@/lib/adapters';
import { SNAPSHOT_RETENTION_POLICIES } from '@/lib/history/retention';
import { NoteSchema, type Note, type SnapshotCause } from '@/lib/schema';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { fail, ok, type CommandResult } from './types';

/**
 * Persist the editor's debounced state through the command boundary.
 *
 * The snapshot is taken before the write. `session` captures the state that
 * was opened; later `auto` entries capture the last durable state at the
 * ten-minute cadence.
 */
export async function saveEditorNoteCommand(
  note: Note,
  snapshotCause: SnapshotCause | null,
  baseUpdatedAt: string,
): Promise<CommandResult<Note>> {
  const parsed = NoteSchema.safeParse(note);
  if (!parsed.success) {
    return fail('invalid_input', 'invalid editor note', parsed.error.issues);
  }
  try {
    const saved = await library.editNote({
      noteId: note.id,
      baseUpdatedAt,
      patch: { doc: parsed.data.doc, title: parsed.data.title },
      history: { source: 'editor', cause: snapshotCause },
      runId: null,
    });
    if (!saved) {
      return fail('conflict', 'this note changed elsewhere');
    }
    const retention = useSettingsStore.getState().settings.snapshotRetention;
    void library
      .pruneSnapshots(note.id, SNAPSHOT_RETENTION_POLICIES[retention])
      .catch(() => {
        // Keeping extra history is the safe failure mode.
      });
    return ok(saved);
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}

/** Only replace the revision the student saw in the conflict dialog. */
export function keepEditorVersionCommand(
  note: Note,
  baseUpdatedAt: string,
): Promise<CommandResult<Note>> {
  return saveEditorNoteCommand(note, 'session', baseUpdatedAt);
}
