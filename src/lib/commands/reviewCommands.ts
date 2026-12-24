/**
 * A lecture reviewed against its recording (plan §4 item 4).
 *
 * Three commands: ask (writes nothing), apply what was accepted, and undo the
 * whole of it. Applying is one `source: 'ai'` version per note touched, it
 * only ever inserts into the student's note, and marks only the transcript.
 */
import { syncLibrary } from '@/lib/state/libraryChanges';
import { library } from '@/lib/adapters';
import {
  AiParseError,
  REVIEW_KINDS,
  estimateLectureReview,
  type LectureReviewResult,
  requestLectureReview,
  type LectureReviewRequest,
  type AiRunOptions,
  type ReviewKind,
  type ReviewProposal,
} from '@/lib/ai';
import i18n from '@/lib/i18n';
import {
  appendedTranscript,
  reviewHeadings,
  reviewPrefixes,
  isTranscriptNote,
  noteUnits,
  transcriptNoteParagraphs,
  type SaidParagraph,
} from '@/lib/review/lecture';
import { newId, type Attachment, type Note } from '@/lib/schema';
import type { ReviewCommand, ReviewItem } from '@/lib/adapters/library/wire.generated';
import type { LectureReviewReceipt } from '@/lib/adapters/library/LibraryAdapter';
import { withNoteWrite } from '@/lib/notes/writeQueue';
import { SNAPSHOT_RETENTION_POLICIES } from '@/lib/history/retention';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { syncEditorNote, useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { formatOffset } from '@/lib/recording/anchors';
import { parseLocalDay } from '@/lib/timetable/meetings';
import { aiFailure, language, providerFor } from './aiCommands';
import { reviewPointRefused, reviewRefusal, type Refusal } from '@/lib/refusals/refusals';
import { slideTexts } from './slideTexts';
import { findTranscriptCommand, isAudioAttachment } from './transcriptionCommands';
import { fail, ok, type CommandResult } from './types';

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
  /** Points left out because the student skipped them in an earlier review. */
  refused: number;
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
  /** The review as far as it has got: to be read, not yet answered. */
  onFindings?(review: LectureReview): void;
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

const pointOf = (proposal: ReviewProposal) => ({
  kind: proposal.kind,
  offsetMs: proposal.offsetMs,
  text:
    proposal.kind === 'missed'
      ? proposal.text
      : proposal.kind === 'stressed'
        ? proposal.quote
        : proposal.title,
});

/** What skipping this row remembers. */
export function skippedPoint(review: LectureReview, proposal: ReviewProposal): Refusal {
  return reviewRefusal(review.noteId, review.recordingId, pointOf(proposal));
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
    const reviewOf = (result: LectureReviewResult): LectureReview => {
      const proposals = result.proposals.filter(
        (proposal) => !reviewPointRefused(attachment.id, pointOf(proposal)),
      );
      return {
        noteId: note.id,
        recordingId: attachment.id,
        transcript: { noteId: transcript.noteId, recordingId: transcript.recordingId },
        slidesUnread,
        ...result,
        proposals,
        refused: result.proposals.length - proposals.length,
      };
    };
    const { onFindings, ...run } = options;
    const result = await requestLectureReview(request, {
      ...run,
      ...(onFindings && {
        onFindings: (proposals: ReviewProposal[]) =>
          onFindings(reviewOf({ proposals, windows: 0, unreadable: 0 })),
      }),
    });
    return ok(reviewOf(result));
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
 * app, by the owner's decision.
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

export type ReviewReceipt = LectureReviewReceipt;

/** Flush the editor before the store reads its durable rows. A student can
 * still type during IPC, so reconcile the returned revision against the
 * editor copy captured immediately before the transaction. */
async function runReview(command: ReviewCommand): Promise<CommandResult<ReviewReceipt>> {
  const ids =
    command.kind === 'undo'
      ? command.notes.map((note) => note.noteId)
      : [
          command.noteId,
          ...(command.items.some((p) => p.kind === 'stressed')
            ? [command.transcriptId]
            : []),
        ];
  const editor = useEditorStore.getState();
  const openId = editor.note && ids.includes(editor.note.id) ? editor.note.id : null;
  const commit = async (): Promise<CommandResult<ReviewReceipt>> => {
    const current = useEditorStore.getState();
    const previous = current.note?.id === openId ? current.note : null;
    if (
      previous &&
      (current.conflict || current.saveState === 'error' || current.saveState === 'dirty')
    ) {
      return fail('conflict', i18n.t('review.changed'));
    }
    const result = await library.reviewCommand(command);
    if ('Err' in result) {
      return fail(
        result.Err,
        i18n.t(command.kind === 'undo' ? 'review.undoChanged' : 'review.changed'),
      );
    }
    const policy =
      SNAPSHOT_RETENTION_POLICIES[useSettingsStore.getState().settings.snapshotRetention];
    for (const updated of result.Ok.notes) {
      if (previous?.id === updated.id) syncEditorNote(previous, updated);
      void library.pruneSnapshots(updated.id, policy).catch(() => {});
    }
    // A refresh failure cannot invalidate the receipt for a committed review.
    await syncLibrary('review').catch(() => {});
    return ok(result.Ok.receipt);
  };
  try {
    if (openId) {
      await editor.flush();
      return await withNoteWrite(openId, commit);
    }
    return await commit();
  } catch (error) {
    return fail('storage_failed', error instanceof Error ? error.message : String(error));
  }
}

export async function applyReviewCommand(
  review: LectureReview,
  acceptedIds: readonly string[],
): Promise<CommandResult<ReviewReceipt>> {
  const wanted = new Set(acceptedIds);
  const items: ReviewItem[] = review.proposals
    .filter((p) => wanted.has(p.id))
    .map((p) =>
      p.kind === 'task'
        ? { kind: 'task', id: p.id, title: p.title, dueAt: p.dueAt, taskId: newId() }
        : p,
    );
  if (!items.length) return fail('invalid_input', 'nothing accepted');
  return runReview({
    kind: 'apply',
    noteId: review.noteId,
    recordingId: review.recordingId,
    transcriptId: review.transcript.noteId,
    transcriptRecordingId: review.transcript.recordingId,
    items,
    label: i18n.t('review.fromLecture'),
    headings: reviewHeadings,
    prefixes: reviewPrefixes,
  });
}

export async function undoReviewCommand(
  receipt: ReviewReceipt,
): Promise<CommandResult<void>> {
  const result = await runReview({
    kind: 'undo',
    notes: receipt.notes,
    tasks: receipt.tasks,
  });
  return result.ok ? ok(undefined) : result;
}
