/**
 * A lecture reviewed against its recording (plan §4 item 4).
 *
 * Three commands: ask (writes nothing), apply what was accepted, and undo the
 * whole of it. Applying is one `source: 'ai'` version per note touched, it
 * only ever inserts into the student's note, and marks only the transcript.
 */
import { assets, library } from '@/lib/adapters';
import {
  AiParseError,
  requestLectureReview,
  type AiRunOptions,
  type ReviewKind,
  type ReviewProposal,
} from '@/lib/ai';
import i18n from '@/lib/i18n';
import {
  appendedTranscript,
  highlightStressed,
  insertMissedPoints,
  isTranscriptNote,
  noteUnits,
  transcriptNoteParagraphs,
  type MissedPoint,
  type NoteUnit,
  type SaidParagraph,
} from '@/lib/review/lecture';
import type { Attachment, Note, NoteDoc } from '@/lib/schema';
import { pdfPageTexts } from '@/lib/pdf/pageText';
import { slideKey } from '@/lib/slides/anchors';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { parseLocalDay } from '@/lib/timetable/meetings';
import { aiFailure, language, providerFor } from './aiCommands';
import { applyNoteUpdate } from './noteCommands';
import { createTaskCommand, trashTasksCommand } from './taskCommands';
import { findTranscriptCommand } from './transcriptionCommands';
import { fail, ok, type CommandResult } from './types';

const AI = { source: 'ai' } as const;

export interface LectureTranscript {
  noteId: string;
  /** The recording its paragraphs are anchored to: the lecture's own when it
   * was appended, the transcript note's copy otherwise. */
  recordingId: string;
  said: SaidParagraph[];
}

export interface LectureReview {
  noteId: string;
  recordingId: string;
  transcript: { noteId: string; recordingId: string };
  proposals: ReviewProposal[];
  windows: number;
  unreadable: number;
  /** PDFs whose slides the note was typed against, and which did not open. */
  slidesUnread: number;
}

/** The words said in a recording: the section appended to its note, else the
 * transcript note that links back to it. */
export async function findLectureTranscriptCommand(
  note: Pick<Note, 'id' | 'doc'>,
  attachment: Pick<Attachment, 'id' | 'assetId'>,
): Promise<LectureTranscript | null> {
  // A transcript has no notes of its own to compare with anything.
  if (isTranscriptNote(note.doc)) return null;
  const appended = appendedTranscript(note.doc, attachment.id);
  if (appended.length) {
    return { noteId: note.id, recordingId: attachment.id, said: appended };
  }
  const found = await findTranscriptCommand(note.id, attachment.assetId);
  const transcript = found ? await library.getNote(found.noteId) : null;
  if (!found || !transcript || transcript.trashedAt) return null;
  const said = transcriptNoteParagraphs(transcript.doc, found.attachmentId);
  return said.length
    ? { noteId: transcript.id, recordingId: found.attachmentId, said }
    : null;
}

export interface ReviewLectureInput {
  noteId: string;
  attachmentId: string;
  kinds: ReviewKind[];
}

export interface ReviewLectureOptions extends AiRunOptions {
  onWindow?(done: number, total: number): void;
}

/** The text of every slide the student's blocks were typed against. A deck
 * removed since is simply not there; one that will not open is counted, because
 * the review goes on without it and should say so. */
async function slideTexts(
  units: NoteUnit[],
  attachments: Attachment[],
  signal?: AbortSignal,
): Promise<{ texts: Map<string, string>; unread: number }> {
  const pages = new Map<string, Set<number>>();
  for (const { slide } of units) {
    if (!slide) continue;
    pages.set(
      slide.attachmentId,
      (pages.get(slide.attachmentId) ?? new Set()).add(slide.page),
    );
  }
  const texts = new Map<string, string>();
  let unread = 0;
  for (const attachment of attachments) {
    const wanted = pages.get(attachment.id);
    if (!wanted || signal?.aborted) continue;
    try {
      const blob = await assets.get(attachment.assetId);
      if (!blob) throw new Error(`no file for ${attachment.id}`);
      for (const [page, text] of await pdfPageTexts(blob, wanted, signal)) {
        texts.set(slideKey({ attachmentId: attachment.id, page }), text);
      }
    } catch {
      unread += 1;
    }
  }
  return { texts, unread };
}

/** Ask for a review. Writes nothing. */
export async function reviewLectureCommand(
  input: ReviewLectureInput,
  options: ReviewLectureOptions = {},
): Promise<CommandResult<LectureReview>> {
  if (!input.kinds.length) return fail('invalid_input', 'nothing to review');
  await useEditorStore.getState().flush();
  const lookup = await providerFor('review');
  if (!lookup.ok) return fail('not_supported', lookup.reason);

  try {
    const note = await library.getNote(input.noteId);
    if (!note || note.trashedAt) return fail('not_found', `no note ${input.noteId}`);
    const attachments = await library.listAttachments(note.id);
    const attachment = attachments.find(
      (candidate) => candidate.id === input.attachmentId,
    );
    const transcript = attachment
      ? await findLectureTranscriptCommand(note, attachment)
      : null;
    if (!attachment || !transcript) {
      return fail('not_found', i18n.t('review.noTranscript'));
    }
    const { tasks, taskNoteLinks } = useLibraryStore.getState();
    const linked = new Set(
      taskNoteLinks.filter((link) => link.noteId === note.id).map((link) => link.taskId),
    );
    const lectureDay = note.lectureKey?.split(':').pop();
    const units = noteUnits(note.doc);
    const slides = await slideTexts(units, attachments, options.signal);
    const result = await requestLectureReview(
      {
        provider: lookup.provider,
        units,
        slides: slides.texts,
        said: transcript.said,
        recordingId: attachment.id,
        kinds: new Set(input.kinds),
        // The timetable knows the day; a file dropped in later does not.
        day:
          lectureDay && /^\d{4}-\d{2}-\d{2}$/.test(lectureDay)
            ? parseLocalDay(lectureDay)
            : new Date(attachment.createdAt),
        existingTasks: tasks
          .filter((task) => linked.has(task.id) && !task.trashedAt)
          .map((task) => task.title),
        language: language(),
      },
      options,
    );
    return ok({
      noteId: note.id,
      recordingId: attachment.id,
      transcript: { noteId: transcript.noteId, recordingId: transcript.recordingId },
      slidesUnread: slides.unread,
      ...result,
    });
  } catch (error) {
    if (error instanceof AiParseError && !options.signal?.aborted) {
      return fail('invalid_input', error.message, { unreadable: true });
    }
    return aiFailure(error, options.signal);
  }
}

/** Everything one Apply did, so that one Undo can take it back. */
export interface ReviewReceipt {
  notes: { noteId: string; before: NoteDoc; updatedAt: string }[];
  tasks: { id: string; updatedAt: string }[];
  applied: string[];
  /** Accepted, but their place in the note is gone. */
  skipped: string[];
  /** Set when a write failed part-way; what is listed above still landed. */
  error?: string;
}

/** The note as it is on disk, with nothing the student typed left behind. */
async function settledNote(noteId: string): Promise<CommandResult<Note>> {
  const editor = useEditorStore.getState();
  if (editor.note?.id === noteId) {
    await editor.flush();
    const after = useEditorStore.getState();
    if (after.conflict || after.saveState === 'error') {
      return fail('conflict', i18n.t('review.changed'));
    }
  }
  const note = await library.getNote(noteId);
  return note && !note.trashedAt ? ok(note) : fail('not_found', `no note ${noteId}`);
}

export async function applyReviewCommand(
  review: LectureReview,
  acceptedIds: readonly string[],
): Promise<CommandResult<ReviewReceipt>> {
  const wanted = new Set(acceptedIds);
  const accepted = review.proposals.filter((proposal) => wanted.has(proposal.id));
  if (!accepted.length) return fail('invalid_input', 'nothing accepted');
  const points: MissedPoint[] = accepted.filter((entry) => entry.kind === 'missed');
  const stressed = accepted.filter((entry) => entry.kind === 'stressed');
  const tasks = accepted.filter((entry) => entry.kind === 'task');
  const receipt: ReviewReceipt = { notes: [], tasks: [], applied: [], skipped: [] };

  try {
    const lecture = await settledNote(review.noteId);
    if (!lecture.ok) return lecture;
    // The transcript may be in this same note, and then both edits are one write.
    const sameNote = review.transcript.noteId === review.noteId;
    let transcript = lecture.value;
    if (!sameNote && stressed.length) {
      const read = await settledNote(review.transcript.noteId);
      if (!read.ok) return read;
      transcript = read.value;
    }

    let spoken = transcript.doc;
    const marked: string[] = [];
    for (const moment of stressed) {
      const next = highlightStressed(spoken, {
        recordingId: review.transcript.recordingId,
        startMs: moment.offsetMs,
        quote: moment.quote,
      });
      if (next) {
        spoken = next;
        marked.push(moment.id);
      } else {
        receipt.skipped.push(moment.id);
      }
    }
    const placed = insertMissedPoints(
      sameNote ? spoken : lecture.value.doc,
      points,
      i18n.t('review.fromLecture'),
    );
    receipt.skipped.push(...placed.skipped);
    const landed = points
      .map((point) => point.id)
      .filter((id) => !placed.skipped.includes(id));

    const writes: { note: Note; doc: NoteDoc; ids: string[] }[] = [];
    if (landed.length || (sameNote && marked.length)) {
      writes.push({
        note: lecture.value,
        doc: placed.doc,
        ids: sameNote ? [...landed, ...marked] : landed,
      });
    }
    if (!sameNote && marked.length) {
      writes.push({ note: transcript, doc: spoken, ids: marked });
    }

    for (const { note, doc, ids } of writes) {
      const written = await applyNoteUpdate(
        { noteId: note.id, doc, baseUpdatedAt: note.updatedAt },
        AI,
      );
      if (!written.ok) {
        // Nothing has landed yet: an ordinary failure, with nothing to undo.
        if (!receipt.applied.length) return written;
        receipt.error = written.message;
        break;
      }
      receipt.notes.push({
        noteId: note.id,
        before: note.doc,
        updatedAt: written.value.updatedAt,
      });
      receipt.applied.push(...ids);
    }

    for (const task of receipt.error ? [] : tasks) {
      const created = await createTaskCommand(
        {
          title: task.title,
          courseId: lecture.value.courseId,
          dueAt: task.dueAt,
          noteIds: [review.noteId],
        },
        AI,
      );
      if (!created.ok) {
        if (!receipt.applied.length) return created;
        receipt.error = created.message;
        break;
      }
      receipt.tasks.push({ id: created.value.id, updatedAt: created.value.updatedAt });
      receipt.applied.push(task.id);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!receipt.applied.length) return fail('storage_failed', message);
    receipt.error = message;
  }

  await useLibraryStore.getState().refreshCurrentView();
  return ok(receipt);
}

/**
 * Take a review back. Checked whole before anything is undone: a note edited
 * since would lose those edits, so nothing moves and the version list is named
 * instead. A task the student has changed since is theirs, and stays.
 */
export async function undoReviewCommand(
  receipt: ReviewReceipt,
): Promise<CommandResult<void>> {
  try {
    for (const { noteId, updatedAt } of receipt.notes) {
      const current = await settledNote(noteId);
      if (!current.ok) return current;
      if (current.value.updatedAt !== updatedAt) {
        return fail('conflict', i18n.t('review.undoChanged'));
      }
    }
    for (const { noteId, before, updatedAt } of receipt.notes) {
      const restored = await applyNoteUpdate(
        { noteId, doc: before, baseUpdatedAt: updatedAt },
        { source: 'user', snapshotCause: 'restore' },
      );
      if (!restored.ok) return restored;
    }
    const untouched: string[] = [];
    for (const { id, updatedAt } of receipt.tasks) {
      const task = await library.getTask(id);
      if (task && !task.trashedAt && task.updatedAt === updatedAt) untouched.push(id);
    }
    if (untouched.length) {
      const trashed = await trashTasksCommand(untouched);
      if (!trashed.ok) return trashed;
    }
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
  await useLibraryStore.getState().refreshCurrentView();
  return ok(undefined);
}
