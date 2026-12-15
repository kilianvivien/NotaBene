/**
 * Acting on a selection rather than a note.
 *
 * Everything here takes a list of note ids and does one thing to all of them.
 * Two rules distinguish these from a `for` loop over the single-note commands:
 *
 * 1. **One refresh, at the end.** `updateNoteCommand` re-runs the note list's
 *    query on the way out, which is right for one note and wasteful twelve
 *    times over. These call `applyNoteUpdate` and refresh once, so the list
 *    never renders a half-applied selection.
 * 2. **Partial failure is carried, not swallowed.** A selection where two
 *    notes moved and one did not is a real outcome, so it comes back in
 *    `BulkResult.failed` rather than as a plain success. No caller reads it
 *    yet — the shell has nowhere to put a "9 of 11 moved" notice, and every
 *    single-note command is voided the same way — but the result is shaped for
 *    that notice rather than needing to be reshaped for it later.
 *
 * Merge lives here too: it is the one bulk action that produces a note instead
 * of changing the ones it was given.
 */
import { syncLibrary } from '@/lib/state/libraryChanges';
import { library } from '@/lib/adapters';
import i18n from '@/lib/i18n';
import { newId, type Note } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore } from '@/lib/state/uiStore';
import { applyNoteSelection, applyNoteUpdate } from './noteCommands';
import {
  cancelledIfRequested,
  fail,
  ok,
  USER,
  type CommandContext,
  type CommandResult,
} from './types';

/** What a bulk write did. `failed` names the notes that did not take, ready
 * for the day the shell can say "9 of 11 moved" instead of nothing. */
export interface BulkResult {
  changed: number;
  failed: { noteId: string; message: string }[];
}

/** What the merge dialog does with the notes it consumed. */
export type MergeSourceFate = 'trash' | 'archive' | 'keep';

export interface MergeNotesInput {
  /**
   * The sources, **in the order they should appear**. The dialog seeds this
   * with `mergeOrder` and lets the student rearrange it, so honouring the list
   * exactly is what makes the preview they moved rows around in the thing that
   * actually gets written.
   */
  noteIds: string[];
  /** Overrides the default, which is the title of whichever note is on top.
   * Trimmed; an empty string falls back to that default. */
  title?: string;
  sourceFate: MergeSourceFate;
  /** Optional optimistic-concurrency tokens for agent/MCP callers. The merge
   * dialog omits these because it owns the live selection it just previewed. */
  baseUpdatedAtByNoteId?: Record<string, string>;
}

/**
 * The order a merge starts from: most recently edited first.
 *
 * Here rather than in the dialog so the default is one rule with one home —
 * the note you touched last is the one you are still thinking about, and it
 * should not need scrolling to reach.
 */
export function mergeOrder<T extends { updatedAt: string }>(notes: T[]): T[] {
  return [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Load the selection in one pass, dropping ids the library no longer has —
 * a note trashed in another window should not fail the whole action. */
async function loadNotes(noteIds: string[]): Promise<Note[]> {
  const notes: Note[] = [];
  for (const noteId of noteIds) {
    const note = await library.getNote(noteId);
    if (note) notes.push(note);
  }
  return notes;
}

/**
 * Apply the same patch to every note in a selection.
 *
 * Nothing here passes `doc` or `title`, so no snapshot is taken — filing a
 * note under a course or adding a tag is not an edit anyone would want to undo
 * from the version list, and twelve of them would bury the versions that
 * matter.
 */
async function patchEach(
  noteIds: string[],
  patch: (note: Note) => Parameters<typeof applyNoteUpdate>[0] | null,
  context: CommandContext,
): Promise<CommandResult<BulkResult>> {
  if (!noteIds.length) return fail('invalid_input', 'nothing selected');
  if (context.signal?.aborted) return fail('cancelled', 'cancelled');
  await useEditorStore.getState().flush();

  const notes = await loadNotes(noteIds);
  if (!notes.length) return fail('not_found', 'none of those notes exist');

  const failed: BulkResult['failed'] = [];
  let changed = 0;
  for (const note of notes) {
    const input = patch(note);
    // `null` means "already in that state" — re-tagging a note that carries
    // the tag should not bump `updatedAt` and reshuffle a date-sorted list.
    if (!input) continue;
    const result = await applyNoteUpdate(input, context);
    if (result.ok) changed += 1;
    else failed.push({ noteId: note.id, message: result.message });
  }

  await syncLibrary('notes');
  return ok({ changed, failed });
}

/** File a whole selection under a course and section — the write behind
 * dropping a multi-selection on a sidebar row, and the Move action in the
 * selection bar. Crossing to a different course clears the section, because a
 * section belongs to exactly one course. */
export async function fileNotesCommand(
  noteIds: string[],
  location: { courseId: string | null; sectionId?: string | null },
  context: CommandContext = USER,
): Promise<CommandResult<BulkResult>> {
  return patchEach(
    noteIds,
    (note) => {
      const sectionId =
        location.sectionId !== undefined
          ? location.sectionId
          : location.courseId === note.courseId
            ? note.sectionId
            : null;
      if (note.courseId === location.courseId && note.sectionId === sectionId)
        return null;
      return { noteId: note.id, courseId: location.courseId, sectionId };
    },
    context,
  );
}

export async function tagNotesCommand(
  noteIds: string[],
  tagId: string,
  mode: 'add' | 'remove',
  context: CommandContext = USER,
): Promise<CommandResult<BulkResult>> {
  return patchEach(
    noteIds,
    (note) => {
      const has = note.tagIds.includes(tagId);
      if (mode === 'add' ? has : !has) return null;
      return {
        noteId: note.id,
        tagIds:
          mode === 'add'
            ? [...note.tagIds, tagId]
            : note.tagIds.filter((id) => id !== tagId),
      };
    },
    context,
  );
}

export async function archiveNotesCommand(
  noteIds: string[],
  archived: boolean,
  context: CommandContext = USER,
): Promise<CommandResult<BulkResult>> {
  const result = await patchEach(
    noteIds,
    (note) => (note.archived === archived ? null : { noteId: note.id, archived }),
    context,
  );
  if (result.ok && archived) await closeAndDeselect(noteIds);
  return result;
}

export async function trashNotesCommand(
  noteIds: string[],
  context: CommandContext = USER,
  baseUpdatedAtByNoteId?: Record<string, string>,
): Promise<CommandResult<BulkResult>> {
  const result = await applyNoteSelection(
    { kind: 'trash', ids: noteIds, trashed: true, bases: baseUpdatedAtByNoteId ?? null },
    context,
  );
  if (!result.ok) return result;
  await closeAndDeselect(noteIds);
  await syncLibrary('notes');
  return ok({ changed: result.value, failed: [] });
}

export async function restoreNotesCommand(
  noteIds: string[],
  context: CommandContext = USER,
  baseUpdatedAtByNoteId?: Record<string, string>,
): Promise<CommandResult<BulkResult>> {
  const result = await applyNoteSelection(
    { kind: 'trash', ids: noteIds, trashed: false, bases: baseUpdatedAtByNoteId ?? null },
    context,
  );
  if (!result.ok) return result;
  useUiStore.getState().clearMultiSelection();
  await syncLibrary('notes');
  return ok({ changed: result.value, failed: [] });
}

/** Rust reads the sources in dialog order and commits their disposition
 * with the merged note. Only a successful commit may change the selection. */
export async function mergeNotesCommand(
  input: MergeNotesInput,
  context: CommandContext = USER,
): Promise<CommandResult<Note>> {
  const cancelled = cancelledIfRequested<Note>(context);
  if (cancelled) return cancelled;
  await useEditorStore.getState().flush();
  const editor = useEditorStore.getState();
  if (
    editor.note &&
    input.noteIds.includes(editor.note.id) &&
    editor.saveState === 'error'
  ) {
    return fail(
      editor.conflict ? 'conflict' : 'storage_failed',
      editor.error ?? i18n.t('save.error'),
    );
  }
  const stopped = cancelledIfRequested<Note>(context);
  if (stopped) return stopped;
  let created: Note;
  try {
    const result = await library.applyNoteBatch(
      {
        kind: 'merge',
        id: newId(),
        ids: input.noteIds,
        bases: input.baseUpdatedAtByNoteId ?? null,
        title: input.title ?? null,
        untitled: i18n.t('noteList.untitled'),
        fate: input.sourceFate,
        agent: context.source === 'agent',
      },
      context.agentRunId ?? null,
      null,
    );
    if ('Err' in result) {
      const error = result.Err;
      if (error.code === 'not_found') return fail(error.code, `no note ${error.noteId}`);
      if (error.code === 'conflict')
        return fail(error.code, 'a note changed after it was read', error);
      return fail(error.code, 'choose at least two notes to merge');
    }
    if (!result.Ok) return fail('storage_failed', i18n.t('save.error'));
    created = result.Ok;
  } catch (error) {
    return fail('storage_failed', String(error));
  }

  // A read-cache failure after commit must not invite a second merge or
  // hide the id from the agent's undo journal.
  const ui = useUiStore.getState();
  ui.clearMultiSelection();
  ui.selectNote(created.id);
  await Promise.allSettled([
    useEditorStore.getState().openNote(created.id),
    useLibraryStore.getState().refreshTags(),
    syncLibrary('notes'),
  ]);
  return ok(created);
}

/** Close the editor if it is showing a note that just left the view, and drop
 * the selection that is now pointing at notes nobody can see. */
async function closeAndDeselect(noteIds: string[]): Promise<void> {
  const editor = useEditorStore.getState();
  if (editor.note && noteIds.includes(editor.note.id)) await editor.closeNote();
  const ui = useUiStore.getState();
  if (ui.selectedNoteId && noteIds.includes(ui.selectedNoteId)) ui.selectNote(null);
  else ui.clearMultiSelection();
}
