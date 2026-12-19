import { library } from '@/lib/adapters';
import type { LectureMoment } from '@/lib/ai/retrieval';
import { formatOffset, parseAudioAnchor } from '@/lib/recording/anchors';
import { isTranscriptNote, noteUnits, transcriptSections } from '@/lib/review/lecture';
import type { Note, NoteDoc } from '@/lib/schema';

async function slidePage(
  note: Note,
  recordingId: string,
  offsetMs: number,
  standalone: boolean,
  courseId: string | null | undefined,
) {
  let lecture = note;
  let attachments = await library.listAttachments(note.id);
  const audio = attachments.find((a) => a.id === recordingId);
  if (!audio) return;
  if (standalone) {
    // A standalone transcript has a copy of the recording with its own id.
    const parentId = note.doc.content[0]?.content?.find((n) => n.type === 'wikiLink')
      ?.attrs?.noteId;
    if (typeof parentId !== 'string' || parentId === note.id) return;
    const parent = await library.getNote(parentId);
    if (
      !parent ||
      parent.trashedAt ||
      parent.archived ||
      (courseId !== undefined && parent.courseId !== courseId)
    )
      return;
    lecture = parent;
    attachments = await library.listAttachments(parentId);
    const originals = attachments.filter((a) => a.assetId === audio.assetId);
    if (originals.length !== 1) return;
    recordingId = originals[0]!.id;
  }
  // The latest cue can also clear the slide. Document order need not be time order.
  let latest = -1;
  let slide = null;
  for (const unit of noteUnits(lecture.doc)) {
    const cue = unit.anchor;
    if (
      cue?.recordingId !== recordingId ||
      cue.offsetMs > offsetMs ||
      cue.offsetMs < latest
    )
      continue;
    latest = cue.offsetMs;
    slide = unit.slide;
  }
  if (slide && attachments.some((a) => a.id === slide.attachmentId)) return slide.page;
}

/** Annotate a prompt copy before packing so the citation costs tokens too. */
export async function lectureMoment(
  note: Note,
  block: number,
  courseId: string | null | undefined,
): Promise<{ doc: NoteDoc; moment?: LectureMoment }> {
  const { doc } = note;
  const index = block - 1;
  const paragraph = doc.content[index];
  const anchor = parseAudioAnchor(paragraph?.attrs?.audioAnchor);
  if (!anchor || paragraph?.type !== 'paragraph') return { doc };
  const standalone = isTranscriptNote(doc);
  if (
    !standalone &&
    !transcriptSections(doc).some(
      (section) =>
        section.recordingId === anchor.recordingId &&
        index >= section.start + 2 &&
        index < section.end,
    )
  )
    return { doc };
  const page = await slidePage(
    note,
    anchor.recordingId,
    anchor.offsetMs,
    standalone,
    courseId,
  ).catch(() => undefined);
  const time = formatOffset(anchor.offsetMs);
  const content = doc.content.slice();
  content[index] = {
    ...paragraph,
    content: [
      { type: 'text', text: `[Transcript ${time}${page ? ', slide ' + page : ''}] ` },
      ...(paragraph.content ?? []),
    ],
  };
  return { doc: { ...doc, content }, moment: { time, page, anchor } };
}
