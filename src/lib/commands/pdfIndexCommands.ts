import { findCitedBlock, type AskCitation } from '@/lib/ai/citations';
import { prosePassage } from '@/lib/search/semantic';
import { parseAudioAnchor } from '@/lib/recording/anchors';
import { library } from '@/lib/adapters';
import { PdfBackfill } from '@/lib/core';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';
import type { NoteSummary } from '@/lib/schema';

let queue: InstanceType<typeof PdfBackfill> | undefined;
type Step =
  | { kind: 'list' }
  | { kind: 'index'; id: string; asset: string; delay: number }
  | { kind: 'idle' };

// Only the I/O runs here. Rust owns ordering, idle delays and coalescing.
export async function indexPdfsCommand() {
  if (!library.pendingPdfs || !library.indexPdf) return;
  const work = (queue ??= new PdfBackfill());
  if (!work.request()) return;
  try {
    let rows: string | undefined;
    for (;;) {
      const step: Step = JSON.parse(work.advance(rows));
      rows = undefined;
      if (step.kind === 'idle') break;
      if (step.kind === 'list') {
        rows = JSON.stringify(await library.pendingPdfs());
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, step.delay));
      try {
        await library.indexPdf(step.id, step.asset);
      } catch {
        console.warn('PDF indexing failed', step.id);
      }
    }
  } catch {
    work.free();
    queue = undefined;
    console.warn('PDF index unavailable');
  }
}

export async function openSearchHitCommand(
  note: Pick<NoteSummary, 'id' | 'pdfHit' | 'semanticBlock'> & {
    updatedAt?: string;
    passageText?: string;
    snippet?: string;
    anchor?: { recordingId: string; offsetMs: number };
  },
) {
  const editor = useEditorStore.getState();
  const alreadyOpen = editor.note?.id === note.id;
  await editor.openNote(note.id, { keepCurrent: true });
  const hit = note.pdfHit;
  if (!hit) {
    const current = useEditorStore.getState().note;
    if (current?.id !== note.id || useUiStore.getState().selectedNoteId !== note.id)
      return;
    let index: number | undefined;
    if (note.anchor) {
      const target = note.anchor;
      current.doc.content.forEach((node, i) => {
        const anchor = parseAudioAnchor(node.attrs?.audioAnchor);
        if (
          anchor?.recordingId === target.recordingId &&
          anchor.offsetMs === target.offsetMs
        )
          index = i;
      });
    } else if (note.semanticBlock !== undefined && note.updatedAt === current.updatedAt) {
      index = note.semanticBlock
        ? note.semanticBlock - 1
        : prosePassage(current.doc, note.passageText ?? note.snippet ?? '');
    }
    if (index !== undefined && index >= 0 && index < current.doc.content.length) {
      useUiStore.setState({ passage: { noteId: note.id, index } });
    }
    return;
  }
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

/** Open the note an answer cited, at the passage it cited. A passage edited or
 * deleted since opens its note and points at nothing. */
export async function openCitationCommand(citation: AskCitation) {
  useUiStore.getState().selectNote(citation.noteId);
  await useEditorStore.getState().openNote(citation.noteId, { keepCurrent: true });
  const current = useEditorStore.getState().note;
  if (
    current?.id !== citation.noteId ||
    useUiStore.getState().selectedNoteId !== citation.noteId
  )
    return;
  const index = findCitedBlock(current.doc, citation);
  if (index !== null)
    useUiStore.setState({ passage: { noteId: citation.noteId, index } });
}
