/**
 * Reopen the note that was open when the app last closed (plan §6 item 5).
 *
 * The first paint after launch used to be an empty editor, and the first
 * thing a student did was find their note again. Only the id is kept, in the
 * webview's storage beside the other UI state: it is where the window was
 * left, not library data, and a backup has no business carrying it.
 */
import { library } from '@/lib/adapters';
import { useEditorStore } from './editorStore';
import { useUiStore } from './uiStore';

const STORAGE_KEY = 'notabene.lastOpenNote';

function read(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function write(noteId: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (noteId) localStorage.setItem(STORAGE_KEY, noteId);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // A full or unavailable store costs the student one click at next launch.
  }
}

/** Follow the open note from now on. Returns the unsubscribe. */
export function rememberOpenNote(): () => void {
  return useEditorStore.subscribe((state, previous) => {
    const id = state.note?.id ?? null;
    if (id === (previous.note?.id ?? null)) return;
    // Closing the window closes nothing first, so a note going away here is a
    // choice — moved to Trash, or the editor put away — and is remembered.
    write(id);
  });
}

/**
 * Open the remembered note, if nothing is open yet and the note is still
 * there and not in Trash. True when it was opened.
 */
export async function restoreLastOpenNote(): Promise<boolean> {
  const noteId = read();
  if (!noteId || useEditorStore.getState().note) return false;
  const note = await library.getNote(noteId).catch(() => null);
  if (!note || note.trashedAt) {
    write(null);
    return false;
  }
  // The student may have clicked a note while this was being read.
  if (useEditorStore.getState().note || useUiStore.getState().selectedNoteId)
    return false;
  useUiStore.getState().selectNote(noteId);
  await useEditorStore.getState().openNote(noteId, { restoring: true });
  return true;
}
