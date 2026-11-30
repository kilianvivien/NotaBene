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
  REVIEW_KINDS,
  estimateLectureReview,
  requestLectureReview,
  type LectureReviewRequest,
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
import { formatOffset } from '@/lib/recording/anchors';
import { parseLocalDay } from '@/lib/timetable/meetings';
import { aiFailure, language, providerFor } from './aiCommands';
import { applyNoteUpdate } from './noteCommands';
import { createTaskCommand, trashTasksCommand } from './taskCommands';
import { findTranscriptCommand, isAudioAttachment } from './transcriptionCommands';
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

/** Everything a review sends, read but not sent. */
interface PreparedReview {
  request: LectureReviewRequest;
  note: Note;
  attachment: Attachment;
  transcript: LectureTranscript;
  slidesUnread: number;
}

async function prepareReview(
  input: ReviewLectureInput,
  signal?: AbortSignal,
): Promise<CommandResult<PreparedReview>> {
  const lookup = await providerFor('review');
  if (!lookup.ok) return fail('not_supported', lookup.reason);
  const note = await library.getNote(input.noteId);
  if (!note || note.trashedAt) return fail('not_found', `no note ${input.noteId}`);
  const attachments = await library.listAttachments(note.id);
  const attachment = attachments.find((candidate) => candidate.id === input.attachmentId);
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
  const slides = await slideTexts(units, attachments, signal);
  const request: LectureReviewRequest = {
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
  };
  return ok({ request, note, attachment, transcript, slidesUnread: slides.unread });
}

/** Ask for a review. Writes nothing. */
export async function reviewLectureCommand(
  input: ReviewLectureInput,
  options: ReviewLectureOptions = {},
): Promise<CommandResult<LectureReview>> {
  if (!input.kinds.length) return fail('invalid_input', 'nothing to review');
  await useEditorStore.getState().flush();
  try {
    const prepared = await prepareReview(input, options.signal);
    if (!prepared.ok) return prepared;
    const { request, note, attachment, transcript, slidesUnread } = prepared.value;
    const result = await requestLectureReview(request, options);
    return ok({
      noteId: note.id,
      recordingId: attachment.id,
      transcript: { noteId: transcript.noteId, recordingId: transcript.recordingId },
      slidesUnread,
      ...result,
    });
  } catch (error) {
    if (error instanceof AiParseError && !options.signal?.aborted) {
      return fail('invalid_input', error.message, { unreadable: true });
    }
    return aiFailure(error, options.signal);
  }
}

// -- review_lecture, for MCP and the agent (propose-only) ----------------------

export interface ReviewLectureToolInput {
  noteId: string;
  /** The recording to review against. Omitted: the newest one on the note
   * that has a transcript. */
  attachmentId?: string;
  kinds?: ReviewKind[];
}

/** Where a point belongs, said so that a person can find it: the words of the
 * block it follows, and the moment in the recording. A block index alone
 * means nothing to someone looking at the note. */
interface ReviewRowPlace {
  /** `m:ss` (or `h:mm:ss`) into the recording, as the lecture player shows it. */
  at: string;
  offsetMs: number;
}

export type ReviewLectureToolRow =
  | (ReviewRowPlace & {
      kind: 'missed';
      why: 'said_not_in_notes';
      point: string;
      /** The student's block the point would follow; `null` for an empty note. */
      afterBlock: { index: number; text: string } | null;
    })
  | (ReviewRowPlace & {
      kind: 'stressed';
      why: 'lecturer_stressed';
      /** Copied from the transcript, so it can be searched for there. */
      quote: string;
    })
  | (ReviewRowPlace & {
      kind: 'task';
      why: 'announced_in_lecture';
      title: string;
      reading: boolean;
      /** A calendar day, `YYYY-MM-DD`, when one was said. */
      due: string | null;
      /** What was said, from the transcript. */
      said: string;
    });

export interface ReviewLectureToolResult {
  noteId: string;
  recordingId: string;
  transcriptNoteId: string;
  /** Always `false`: the review proposes and the student applies it in the
   * Review tab. Saying so in the result stops a model reporting it applied. */
  written: false;
  rows: ReviewLectureToolRow[];
  windows: number;
  /** Stretches of the lecture whose answer could not be read. */
  unreadable: number;
  slidesUnread: number;
}

const EXCERPT = 160;
const excerpt = (text: string) =>
  text.length > EXCERPT ? `${text.slice(0, EXCERPT - 1).trimEnd()}…` : text;

/**
 * The recording a tool call reviews, and the words said in it — or a refusal
 * a model can act on. Messages here are for a model, not the student: they
 * say what is missing and who can fix it, and that nothing was spent.
 */
export async function lectureForToolCommand(
  input: Pick<ReviewLectureToolInput, 'noteId' | 'attachmentId'>,
): Promise<
  CommandResult<{ note: Note; attachment: Attachment; transcript: LectureTranscript }>
> {
  const note = await library.getNote(input.noteId);
  if (!note || note.trashedAt) return fail('not_found', `no note ${input.noteId}`);
  if (isTranscriptNote(note.doc)) {
    return fail(
      'invalid_input',
      'this note is itself a transcript. Call review_lecture on the lecture note it belongs to (the note that links to it). Nothing was reviewed.',
    );
  }
  const attachments = await library.listAttachments(note.id);
  const recordings = attachments
    .filter((attachment) =>
      input.attachmentId
        ? attachment.id === input.attachmentId
        : isAudioAttachment(attachment),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!recordings.length) {
    return fail(
      'not_found',
      input.attachmentId
        ? `note ${note.id} has no attachment ${input.attachmentId}. Omit attachmentId to use the note's own recording. Nothing was reviewed.`
        : `note ${note.id} has no lecture recording. review_lecture compares a note with the transcript of a recording attached to it; there is nothing to review. Nothing was spent.`,
    );
  }
  for (const attachment of recordings) {
    const transcript = await findLectureTranscriptCommand(note, attachment);
    if (transcript) return ok({ note, attachment, transcript });
  }
  return fail(
    'not_found',
    `the recording on note ${note.id} has not been transcribed yet, so there is nothing to compare the notes with. Ask the student to transcribe it (Transcribe in the lecture player), then call review_lecture again. Nothing was reviewed and nothing was spent.`,
  );
}

/**
 * The lecture review for MCP and the agent. **Propose-only**: it runs the
 * same review the Review tab does and returns what it found. Nothing is
 * written — there is no tool to apply a review; the student does that in the
 * app (an open question for the owner, see the 1.6 PR).
 */
export async function reviewLectureForToolCommand(
  input: ReviewLectureToolInput,
  options: AiRunOptions = {},
): Promise<CommandResult<ReviewLectureToolResult>> {
  const found = await lectureForToolCommand(input);
  if (!found.ok) return found;
  const { note, attachment, transcript } = found.value;
  const review = await reviewLectureCommand(
    {
      noteId: note.id,
      attachmentId: attachment.id,
      kinds: input.kinds ?? [...REVIEW_KINDS],
    },
    options,
  );
  if (!review.ok) return review;

  const place = (offsetMs: number): ReviewRowPlace => ({
    at: formatOffset(offsetMs),
    offsetMs,
  });
  const rows = review.value.proposals.map((proposal): ReviewLectureToolRow => {
    if (proposal.kind === 'missed') {
      return {
        kind: 'missed',
        why: 'said_not_in_notes',
        point: proposal.text,
        afterBlock: proposal.after
          ? { index: proposal.after.index, text: excerpt(proposal.after.text) }
          : null,
        ...place(proposal.offsetMs),
      };
    }
    if (proposal.kind === 'stressed') {
      return {
        kind: 'stressed',
        why: 'lecturer_stressed',
        quote: proposal.quote,
        ...place(proposal.offsetMs),
      };
    }
    return {
      kind: 'task',
      why: 'announced_in_lecture',
      title: proposal.title,
      reading: proposal.reading,
      due: proposal.dueAt ? proposal.dueAt.slice(0, 10) : null,
      said: excerpt(proposal.excerpt),
      ...place(proposal.offsetMs),
    };
  });
  // In the order they happened, which is how a person goes through a lecture.
  rows.sort((a, b) => a.offsetMs - b.offsetMs);

  return ok({
    noteId: note.id,
    recordingId: attachment.id,
    transcriptNoteId: transcript.noteId,
    written: false,
    rows,
    windows: review.value.windows,
    unreadable: review.value.unreadable,
    slidesUnread: review.value.slidesUnread,
  });
}

/** What a `review_lecture` call would cost, for a run's token ceiling. Zero for
 * one that will be refused before any model is called. */
export async function estimateReviewForToolCommand(
  input: ReviewLectureToolInput,
): Promise<number> {
  const found = await lectureForToolCommand(input);
  if (!found.ok) return 0;
  const prepared = await prepareReview({
    noteId: found.value.note.id,
    attachmentId: found.value.attachment.id,
    kinds: input.kinds ?? [...REVIEW_KINDS],
  });
  return prepared.ok ? estimateLectureReview(prepared.value.request) : 0;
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
