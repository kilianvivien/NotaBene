/**
 * The PDFs attached to the open note, which is what may be shown beside it
 * (plan §4 item 6). Which one is showing, and where, is `uiStore.slides`: that
 * is window layout, and the inspector's own actions have to be able to put it
 * away.
 */
import { create } from 'zustand';
import { library } from '@/lib/adapters';
import { attachmentPreviewKind } from '@/lib/attachments/previewSupport';
import type { Attachment } from '@/lib/schema';
import { fail, ok, type CommandResult } from '@/lib/commands/types';
import { useEditorStore } from './editorStore';
import { useUiStore, type SlideView } from './uiStore';

interface SlidesState {
  noteId: string | null;
  /** Newest first. */
  decks: Attachment[];
  /** An empty list is an answer only once it has been read. */
  loaded: boolean;
  load(noteId: string): Promise<void>;
}

export const useSlidesStore = create<SlidesState>((set) => ({
  noteId: null,
  decks: [],
  loaded: false,

  async load(noteId) {
    set((state) =>
      state.noteId === noteId ? state : { noteId, decks: [], loaded: false },
    );
    const attachments = await library.listAttachments(noteId);
    const decks = attachments
      .filter((attachment) => attachmentPreviewKind(attachment.name, '') === 'pdf')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    set((state) => (state.noteId === noteId ? { decks, loaded: true } : state));
    // The deck on screen may be the one that was just removed.
    const { slides, closeSlides } = useUiStore.getState();
    if (
      slides?.noteId === noteId &&
      !decks.some((deck) => deck.id === slides.attachmentId)
    ) {
      closeSlides();
    }
  },
}));

/** The slide on screen, if there is one: the pane's note is the open note, and
 * the window is showing notes at all. */
export function visibleSlide(): SlideView | null {
  const { slides, view, trashTab } = useUiStore.getState();
  const tasks = view.kind === 'tasks' || (view.kind === 'trash' && trashTab === 'tasks');
  return !tasks && slides && slides.noteId === useEditorStore.getState().note?.id
    ? slides
    : null;
}

/** The deck last shown in this note, or its newest — and away again if there
 * is one on screen already. */
export function toggleSlides(noFile: string): CommandResult<unknown> {
  const ui = useUiStore.getState();
  if (visibleSlide()) {
    ui.closeSlides();
    return ok(undefined);
  }
  const noteId = useEditorStore.getState().note?.id;
  const { noteId: loaded, decks } = useSlidesStore.getState();
  const available = loaded === noteId ? decks : [];
  const last = noteId ? ui.lastSlides[noteId] : undefined;
  const deck = available.find((entry) => entry.id === last) ?? available[0];
  if (!noteId || !deck) {
    ui.showStatusNotice(noFile);
    return fail('not_found', noFile);
  }
  ui.openSlides(deck);
  return ok(undefined);
}
