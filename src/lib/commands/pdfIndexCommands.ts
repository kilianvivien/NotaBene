import { docToMarkdown } from '@/editor/markdown';
import { inlineText } from '@/lib/review/lecture';
import { prosePassage } from '@/lib/search/semantic';
import { parseAudioAnchor } from '@/lib/recording/anchors';
import { library } from '@/lib/adapters';
import { typingRests } from '@/lib/utils/typing';
import { PdfBackfill } from '@/lib/core';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';
import type { DocNode, NoteDoc, NoteSummary } from '@/lib/schema';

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
      await typingRests();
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

/** Where a block that was read earlier is now. The note may have been edited
 * since: the same block nearest its old place, else its moment of the
 * recording, else its words. Nothing rather than a guess. */
export function findBlock(
  doc: NoteDoc,
  { index, node }: { index: number; node: DocNode },
): number | undefined {
  const text = (block: DocNode) => docToMarkdown({ type: 'doc', content: [block] });
  const wanted = text(node);
  const same = doc.content.flatMap((block, at) => (text(block) === wanted ? [at] : []));
  if (same.length)
    return same.reduce((a, b) => (Math.abs(b - index) < Math.abs(a - index) ? b : a));
  const moment = parseAudioAnchor(node.attrs?.audioAnchor);
  if (moment) {
    const at = doc.content.findIndex((block) => {
      const anchor = parseAudioAnchor(block.attrs?.audioAnchor);
      return (
        anchor?.recordingId === moment.recordingId && anchor.offsetMs === moment.offsetMs
      );
    });
    if (at >= 0) return at;
  }
  return prosePassage(doc, inlineText(node));
}

export async function openSearchHitCommand(
  note: Pick<NoteSummary, 'id' | 'pdfHit' | 'semanticBlock'> & {
    updatedAt?: string;
    passageText?: string;
    snippet?: string;
    anchor?: { recordingId: string; offsetMs: number };
    /** A block that an answer referred to. */
    passage?: { index: number; node: DocNode };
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
    if (note.passage) {
      index = findBlock(current.doc, note.passage);
    } else if (note.anchor) {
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
