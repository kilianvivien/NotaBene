import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiTransport,
  asr,
  asrRegistry,
  library,
  secrets,
  type AsrEngine,
} from '@/lib/adapters';
import { secretKeyFor } from '@/lib/ai';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { isTranscriptNote, locatorFor, noteUnits } from '@/lib/review/lecture';
import type { Attachment, DocNode, Note } from '@/lib/schema';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { isOverlayOpen, useUiStore } from '@/lib/state/uiStore';
import { runAppCommand } from './appCommands';
import {
  applyReviewCommand,
  findLectureTranscriptCommand,
  reviewLectureCommand,
  undoReviewCommand,
  type LectureReview,
} from './reviewCommands';
import { transcribeAttachmentCommand } from './transcriptionCommands';
import { updateNoteCommand } from './noteCommands';

const p = (text: string, offsetMs: number): DocNode => ({
  type: 'paragraph',
  attrs: { audioAnchor: { recordingId: 'rec-1', offsetMs } },
  content: [{ type: 'text', text }],
});

/** A lecture transcribed by the real pipeline, so this breaks if it ever
 * writes something the review no longer recognises. */
async function lecture(
  destination: 'append' | 'new-note',
): Promise<{ note: Note; attachment: Attachment }> {
  const seeded = memoryLibraryAdapter.seedNote({
    title: 'Cours 4',
    lectureKey: 'meeting:2026-11-16',
    doc: { type: 'doc', content: [p('Définition', 1_000), p('Exemple', 50_000)] },
  });
  const attachment: Attachment = {
    id: 'rec-1',
    noteId: seeded.id,
    assetId: 'a'.repeat(64),
    name: 'Cours.m4a',
    createdAt: '2026-11-27T08:00:00.000Z',
    annotations: [],
    url: null,
    fetchedAt: null,
    importedAnnotationKeys: [],
  };
  await library.upsertAttachment(attachment);
  const engine: AsrEngine = {
    id: 'mistral-api',
    capabilities: () => ({
      local: false,
      window: { seconds: 600, overlapSeconds: 3 },
      wordTimestamps: false,
      confidences: false,
      languageHint: false,
      vocabulary: 'context-bias',
      maxVocabularyTerms: 100,
      provider: 'mistral',
    }),
    status: async () => ({ kind: 'ready' }),
    transcribeWindow: async () => ({
      language: 'fr',
      segments: [
        { start: 2, end: 6, text: 'Voici une distinction oubliée.', words: [] },
        { start: 60, end: 66, text: 'Ce sera à l’examen.', words: [] },
        { start: 120, end: 126, text: 'Lisez le chapitre deux.', words: [] },
      ],
    }),
  };
  vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(engine);
  const done = await transcribeAttachmentCommand({
    noteId: seeded.id,
    attachmentId: attachment.id,
    engineId: 'mistral-api',
    language: 'auto',
    destination,
    useCourseVocabulary: false,
  });
  if (!done.ok) throw new Error(done.message);
  return { note: (await library.getNote(seeded.id))!, attachment };
}

async function reviewOf(destination: 'append' | 'new-note'): Promise<LectureReview> {
  const { note, attachment } = await lecture(destination);
  const transcript = (await findLectureTranscriptCommand(note, attachment))!;
  return {
    noteId: note.id,
    recordingId: 'rec-1',
    transcript: { noteId: transcript.noteId, recordingId: transcript.recordingId },
    windows: 1,
    unreadable: 0,
    slidesUnread: 0,
    proposals: [
      {
        kind: 'missed',
        id: 'm',
        after: locatorFor(noteUnits(note.doc)[0]!),
        recordingId: 'rec-1',
        offsetMs: 2_000,
        text: 'Une distinction',
      },
      { kind: 'stressed', id: 's', offsetMs: 60_000, quote: 'Ce sera à l’examen' },
      {
        kind: 'task',
        id: 't',
        offsetMs: 120_000,
        title: 'Lire le chapitre 2',
        reading: true,
        dueAt: null,
        excerpt: '',
      },
    ],
  };
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await useEditorStore.getState().closeNote();
  memoryLibraryAdapter.reset();
  useRecordingStore.setState({ status: 'idle' });
  await useLibraryStore.getState().refreshTasks();
  vi.spyOn(asr, 'prepare').mockResolvedValue({
    jobId: 'job',
    durationMs: 600_000,
    windows: [{ index: 0, startMs: 0, endMs: 600_000 }],
  });
  vi.spyOn(asr, 'release').mockResolvedValue();
});

describe.each(['append', 'new-note'] as const)('a transcript by %s', (destination) => {
  it('is found, without taking its words for the student’s', async () => {
    const { note, attachment } = await lecture(destination);
    const found = await findLectureTranscriptCommand(note, attachment);
    expect(found?.said.map((entry) => entry.text)).toEqual([
      'Voici une distinction oubliée.',
      'Ce sera à l’examen.',
      'Lisez le chapitre deux.',
    ]);
    expect(noteUnits(note.doc).map((unit) => unit.text)).toEqual([
      'Définition',
      'Exemple',
    ]);
    if (destination === 'new-note') {
      expect(found!.noteId).not.toBe(note.id);
      expect(isTranscriptNote((await library.getNote(found!.noteId))!.doc)).toBe(true);
    }
  });

  it('applies everything as one version, and undoes it as one', async () => {
    const review = await reviewOf(destination);
    const before = (await library.getNote(review.noteId))!;
    const spoken = (await library.getNote(review.transcript.noteId))!;
    const snapshots = (await library.listSnapshots(review.noteId)).length;

    const applied = await applyReviewCommand(review, ['m', 's', 't']);
    if (!applied.ok) throw new Error(applied.message);
    expect([...applied.value.applied].sort()).toEqual(['m', 's', 't']);

    const after = (await library.getNote(review.noteId))!;
    expect(after.doc.content[1]!.type).toBe('callout');
    expect(after.doc.content[0]).toEqual(before.doc.content[0]);
    const marked = (await library.getNote(review.transcript.noteId))!;
    expect(JSON.stringify(marked.doc)).toContain('nb-mark-stressed');
    const history = await library.listSnapshots(review.noteId);
    expect(history).toHaveLength(snapshots + 1);
    expect(history.some((entry) => entry.cause === 'ai')).toBe(true);
    const [task] = await library.listTasks({ scope: 'all' });
    expect(task!.title).toBe('Lire le chapitre 2');
    expect(await library.listTaskNoteLinks()).toMatchObject([{ noteId: review.noteId }]);

    expect((await undoReviewCommand(applied.value)).ok).toBe(true);
    expect((await library.getNote(review.noteId))!.doc).toEqual(before.doc);
    expect((await library.getNote(review.transcript.noteId))!.doc).toEqual(spoken.doc);
    expect((await library.getTask(task!.id))!.trashedAt).not.toBeNull();
  });
});

describe('applying and undoing', () => {
  it('writes only what was accepted', async () => {
    const review = await reviewOf('append');
    const applied = await applyReviewCommand(review, ['t']);
    expect(applied.ok && applied.value).toMatchObject({ applied: ['t'], notes: [] });
    expect((await applyReviewCommand(review, [])).ok).toBe(false);
  });

  it('includes what was typed after the review, unsaved', async () => {
    const review = await reviewOf('append');
    await useEditorStore.getState().openNote(review.noteId);
    const open = useEditorStore.getState().note!;
    useEditorStore.getState().applyDoc({
      ...open.doc,
      content: [p('Ajout', 80_000), ...open.doc.content],
    });
    const applied = await applyReviewCommand(review, ['m']);
    expect(applied.ok).toBe(true);
    const { doc } = (await library.getNote(review.noteId))!;
    expect(doc.content.slice(0, 3).map((node) => node.type)).toEqual([
      'paragraph',
      'paragraph',
      'callout',
    ]);
    expect(useEditorStore.getState().note!.doc).toEqual(doc);
    expect(useEditorStore.getState().conflict).toBeNull();
  });

  it('leaves a point out when its block was deleted, and says so', async () => {
    const review = await reviewOf('append');
    const note = (await library.getNote(review.noteId))!;
    await updateNoteCommand({
      noteId: note.id,
      doc: { ...note.doc, content: note.doc.content.slice(1) },
    });
    const applied = await applyReviewCommand(review, ['m', 't']);
    expect(applied.ok && applied.value).toMatchObject({ applied: ['t'], skipped: ['m'] });
  });

  it('refuses to undo over later edits, moving nothing', async () => {
    const review = await reviewOf('append');
    const applied = await applyReviewCommand(review, ['m', 't']);
    if (!applied.ok) throw new Error(applied.message);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await updateNoteCommand({ noteId: review.noteId, title: 'Renommé' });
    const undone = await undoReviewCommand(applied.value);
    expect(undone.ok === false && undone.code).toBe('conflict');
    const [task] = await library.listTasks({ scope: 'all' });
    expect(task!.trashedAt).toBeNull();
  });

  it('reports what landed when a later write fails', async () => {
    const review = await reviewOf('append');
    vi.spyOn(library, 'upsertTask').mockRejectedValue(new Error('disk full'));
    const applied = await applyReviewCommand(review, ['m', 't']);
    expect(applied.ok && applied.value).toMatchObject({ applied: ['m'] });
    expect(applied.ok && applied.value.error).toContain('disk full');
  });
});

describe('reviewLectureCommand', () => {
  beforeEach(async () => {
    await secrets.set(secretKeyFor('openai'), 'k');
    await useAiStore.getState().refreshProviders();
  });

  it('counts "next Monday" from the timetable’s day, and writes nothing', async () => {
    const { note } = await lecture('append');
    const send = vi.spyOn(aiTransport, 'request').mockResolvedValue({
      status: 200,
      headers: {},
      body: JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                missed: [{ note: 1, said: 0, text: 'Oubli' }],
                stressed: [],
                tasks: [],
              }),
            },
          },
        ],
      }),
    });
    const result = await reviewLectureCommand({
      noteId: note.id,
      attachmentId: 'rec-1',
      kinds: ['missed', 'stressed', 'task'],
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.value.proposals).toHaveLength(1);
    expect(JSON.stringify(send.mock.calls[0])).toContain('Monday 2026-11-16');
    expect((await library.getNote(note.id))!.updatedAt).toBe(note.updatedAt);
  });

  it('asks for a transcript instead of calling a model without one', async () => {
    const note = memoryLibraryAdapter.seedNote({ title: 'Sans audio' });
    const send = vi.spyOn(aiTransport, 'request');
    const result = await reviewLectureCommand({
      noteId: note.id,
      attachmentId: 'rec-1',
      kinds: ['missed'],
    });
    expect(result.ok === false && result.code).toBe('not_found');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('lecture.review', () => {
  it('opens on the lecture, and never strands an overlay on its transcript', async () => {
    const { note, attachment } = await lecture('new-note');
    const transcript = (await findLectureTranscriptCommand(note, attachment))!;
    const run = async (noteId: string, recordings: Attachment[]) => {
      await useEditorStore.getState().openNote(noteId);
      useLecturePlaybackStore.getState().setRecordings(noteId, recordings);
      await runAppCommand('lecture.review');
      return isOverlayOpen(useUiStore.getState());
    };
    const copies = await library.listAttachments(transcript.noteId);
    expect(copies).toHaveLength(1);
    expect(await run(transcript.noteId, copies)).toBe(false);
    expect(await run(note.id, [attachment])).toBe(true);
    useUiStore.getState().setReviewTarget(null);
  });
});
