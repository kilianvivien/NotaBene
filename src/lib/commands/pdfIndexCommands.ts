import { library } from '@/lib/adapters';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';
import type { NoteSummary } from '@/lib/schema';

let running = false;
let requested = false;

// One helper at a time, even when a batch of attachments arrives during backfill.
// Failed conversions remain pending for the next launch.
export async function indexPdfsCommand() {
  if (!library.pendingPdfs || !library.indexPdf) return;
  requested = true;
  if (running) return;
  running = true;
  try {
    do {
      requested = false;
      const pending = await library.pendingPdfs();
      for (const [id, asset] of pending) {
        await new Promise((resolve) => setTimeout(resolve, 32));
        try {
          await library.indexPdf(id, asset);
        } catch {
          console.warn('PDF indexing failed', id);
        }
      }
      const view = useLibraryStore.getState();
      if (pending.length && view.lastQuery.pdfPages) await view.refreshCurrentView();
    } while (requested);
  } catch {
    console.warn('PDF index unavailable');
  } finally {
    running = false;
  }
}

export async function openSearchHitCommand(note: Pick<NoteSummary, 'id' | 'pdfHit'>) {
  const editor = useEditorStore.getState();
  const alreadyOpen = editor.note?.id === note.id;
  await editor.openNote(note.id, { keepCurrent: true });
  const hit = note.pdfHit;
  if (!hit) return;
  const attachment = (await library.listAttachments(note.id)).find(
    (a) => a.id === hit.attachmentId,
  );
  const ui = useUiStore.getState();
  if (
    !attachment ||
    ui.selectedNoteId !== note.id ||
    useEditorStore.getState().note?.id !== note.id
  )
    return;
  if (alreadyOpen) ui.openSlides(attachment, hit.page);
  else ui.openPdfReader(attachment, hit.page);
}
