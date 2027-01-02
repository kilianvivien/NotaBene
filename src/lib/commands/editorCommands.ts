import { library } from '@/lib/adapters';
import { SNAPSHOT_RETENTION_POLICIES } from '@/lib/history/retention';
import { editorChange } from '@/lib/notes/editorSteps';
import type { Note } from '@/lib/schema';
import { useSettingsStore } from '@/lib/state/settingsStore';
import type { EditorMoves } from '@/lib/state/libraryStore';
import { fail, ok, type CommandResult } from './types';

/** A save, and what it moved beside the title and text. */
export interface EditorSave {
  note: Note;
  moved: EditorMoves;
}

/**
 * Persist the editor's debounced state through the command boundary.
 *
 * The snapshot is taken before the write. `session` captures the state that
 * was opened; later `auto` entries capture the last durable state at the
 * ten-minute cadence.
 */
export async function saveEditorNoteCommand(
  note: Note,
  snapshotCause: 'session' | 'auto' | null,
  base: Note,
  checkpoints: Note[] = [],
): Promise<CommandResult<EditorSave>> {
  if (note.id !== base.id) return fail('invalid_input', 'mismatched editor base');
  try {
    const change = editorChange(base, note);
    if (checkpoints.length) {
      change.checkpoints = checkpoints.map((target) => {
        const { title, steps } = editorChange(base, target);
        return { title, steps };
      });
    }
    const receipt = await library.saveSteps(change, snapshotCause);
    if (!receipt) return fail('conflict', 'this note changed elsewhere');
    const { from, to, insert, updatedAt, taskLinks, features } = receipt;
    const saved = {
      ...note,
      updatedAt,
      plainText: base.plainText.slice(0, from) + insert + base.plainText.slice(to),
    };
    // Only a new version can make an old one surplus.
    if (snapshotCause) {
      const retention = useSettingsStore.getState().settings.snapshotRetention;
      void library
        .pruneSnapshots(note.id, SNAPSHOT_RETENTION_POLICIES[retention])
        .catch(() => {
          // Keeping extra history is the safe failure mode.
        });
    }
    return ok({ note: saved, moved: { taskLinks, features } });
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}

/** Only replace the revision the student saw in the conflict dialog. */
export async function keepEditorVersionCommand(
  note: Note,
  theirs: Note,
): Promise<CommandResult<Note>> {
  const saved = await saveEditorNoteCommand(
    { ...theirs, doc: note.doc, title: note.title },
    'session',
    theirs,
  );
  return saved.ok ? ok(saved.value.note) : saved;
}
