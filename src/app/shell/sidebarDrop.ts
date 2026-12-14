/**
 * What a sidebar row is and does without drawing it: which view it stands
 * for, its classes, and what a note dropped on it does.
 */
import { type LucideIcon } from 'lucide-react';
import {
  archiveNotesCommand,
  fileNotesCommand,
  trashNotesCommand,
  updateNoteCommand,
} from '@/lib/commands';
import { selectionFor, useUiStore, type ViewKind } from '@/lib/state/uiStore';

export interface SmartView {
  view: ViewKind;
  icon: LucideIcon;
  labelKey: string;
}

export function sameView(a: ViewKind, b: ViewKind): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'course' && b.kind === 'course') {
    return a.courseId === b.courseId && a.sectionId === b.sectionId;
  }
  if (a.kind === 'tag' && b.kind === 'tag') return a.tagId === b.tagId;
  if (a.kind === 'savedSearch' && b.kind === 'savedSearch') {
    return a.savedSearchId === b.savedSearchId;
  }
  // The library-wide Tasks row must not light up while a course's tasks are on
  // screen, and vice versa.
  if (a.kind === 'tasks' && b.kind === 'tasks') return a.courseId === b.courseId;
  return true;
}

/** A source-list row as Tahoe draws one: 30px tall, a 9px radius, the
 * glyph in the accent and the label in ordinary text. */
export const rowClass =
  'nb-sidebar-row group flex h-[30px] w-full items-center gap-[9px] rounded-[9px] px-[9px] text-[13px] text-nb-text transition-colors duration-[var(--nb-t-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--nb-accent-ring)]';

/** The selected row is a neutral fill, not the accent: the accent already
 * marks every glyph, and a tinted row beside a tinted note-list selection
 * read as two competing selections. */
export const rowSelectedClass = 'bg-[var(--nb-active)] font-medium';

export const rowIdleClass = 'hover:bg-[var(--nb-hover)]';

export function rowStateClass(selected: boolean): string {
  return selected ? rowSelectedClass : rowIdleClass;
}

/** How a row looks while an acceptable note is hovering over it. Deliberately
 * loud — a drop target you have to squint at is a drop target that gets missed,
 * and a mis-drop files a note somewhere the student will not look for it. */
export const dropClass =
  'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)] ring-1 ring-inset ring-[var(--nb-accent)]';

/** What each smart view does with a note dropped on it. `null` means the view
 * has no sensible answer — "all notes" is not a place.
 *
 * Every one takes the whole selection when the dragged note is part of one:
 * dragging eleven highlighted notes onto a course and having one of them move
 * is the failure this expansion exists to prevent. `selectionFor` decides,
 * so the rule is the same here as in the note list's context menu. */
export function smartViewDrop(
  view: ViewKind,
): ((noteId: string) => Promise<unknown>) | null {
  switch (view.kind) {
    case 'inbox':
      return (noteId) =>
        fileNotesCommand(selectionFor(noteId), { courseId: null, sectionId: null });
    case 'pinned':
      return (noteId) => archiveOrPin(noteId, { pinned: true });
    case 'archived':
      return (noteId) => archiveNotesCommand(selectionFor(noteId), true);
    case 'trash':
      return (noteId) => trashNotesCommand(selectionFor(noteId));
    case 'tasks':
      // A note dropped here does not become a task — it opens the dialog with
      // the link already made, so the student still says what the task is.
      return async (noteId) =>
        useUiStore.getState().openTaskDialog({ noteIds: selectionFor(noteId) });
    default:
      return null;
  }
}

/** Pinning has no bulk command of its own — it is the one flag nothing else
 * needed in a batch — so the selection is walked here. */
async function archiveOrPin(
  noteId: string,
  patch: { pinned: boolean },
): Promise<void> {
  for (const id of selectionFor(noteId)) {
    await updateNoteCommand({ noteId: id, ...patch });
  }
}

// -- Rows --------------------------------------------------------------------
