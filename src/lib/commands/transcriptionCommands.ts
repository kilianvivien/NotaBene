/**
 * A lecture recording, or any audio attachment, becomes a transcript (plan
 * §10.3).
 *
 * One pipeline for every engine, the way `synthesizePodcastCommand` drives
 * any speech engine a segment at a time: prepare the audio in Rust, settle
 * the language, transcribe window by window, stitch, group into paragraphs,
 * write. Progress is per window on every engine, and a cancel lands within
 * one — the Apple helper is killed mid-window, a hosted call is aborted.
 *
 * The transcript is a note whose paragraphs carry the same `audioAnchor` the
 * student's own blocks do, so the lecture player and its markers work on it
 * with nothing new. No `SCHEMA_VERSION` bump: the note, the anchors and the
 * attachment are all things the library already holds.
 *
 * Never a fallback. The engine is the one the student chose; if it cannot
 * run, the job says why and stops — a local failure is not a reason to send
 * the lecture anywhere.
 */
import {
  asr,
  asrRegistry,
  library,
  type AsrEngine,
  type AsrLanguage,
  type AsrWindow,
} from '@/lib/adapters';
import { APPLE_LOCALES } from '@/lib/adapters';
import { attachmentPreviewKind } from '@/lib/attachments/previewSupport';
import i18n from '@/lib/i18n';
import { newId, type Attachment, type DocNode, type Note } from '@/lib/schema';
import type { LiveFinal } from '@/lib/schema/transcript';
import { useEditorStore } from '@/lib/state/editorStore';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { useDictationStore } from '@/lib/state/dictationStore';
import { stitchWindows, type WindowTranscript } from '@/lib/transcript/stitch';
import { groupParagraphs } from '@/lib/transcript/paragraphs';
import { transcriptBlocks } from '@/lib/transcript/document';
import {
  correctFromVocabulary,
  hintTerms,
  lectureVocabulary,
  type LectureTerm,
} from '@/lib/transcript/vocabulary';
import { loadCourseVocabulary } from '@/lib/vocabulary';
import { formatOffset } from '@/lib/recording/anchors';
import { noteUnits } from '@/lib/review/lecture';
import { slideTexts } from './slideTexts';
import { respellingRefused } from '@/lib/refusals/refusals';
import { rememberRespellings, settleRespellings } from '@/lib/refusals/respellings';
import { copyAttachmentCommand } from './assetCommands';
import { createNoteCommand, updateNoteCommand } from './noteCommands';
import { ensureTagCommand } from './organizationCommands';
import { fail, ok, type CommandResult } from './types';

const AI = { source: 'ai' } as const;
const LANGUAGES: AsrLanguage[] = ['fr', 'en'];

export type TranscriptionDestination = 'new-note' | 'append';

export interface TranscribeInput {
  /** The note the audio is attached to. */
  noteId: string;
  attachmentId: string;
  engineId: Parameters<typeof asrRegistry.get>[0];
  language: 'auto' | AsrLanguage;
  destination: TranscriptionDestination;
  useCourseVocabulary: boolean;
}

export type TranscriptionStage = 'preparing' | 'language' | 'transcribing' | 'writing';

export interface TranscribeOptions {
  signal?: AbortSignal;
  onProgress?(progress: {
    stage: TranscriptionStage;
    done: number;
    total: number;
    language?: AsrLanguage | null;
  }): void;
}

export interface TranscriptionOutcome {
  /** Where the transcript is: the new note, or the lecture note itself. */
  noteId: string;
  /** Highlighted runs of doubtful words. */
  passages: number;
  /** Doubtful words respelled from the lecture's vocabulary (still
   * highlighted, so they are also among the passages). */
  corrected: number;
  language: string | null;
  durationMs: number;
}

/** `ASR_LANGUAGE_NOT_INSTALLED: fr-FR` → the code the dialog translates. */
export function asrCode(message: string): string | null {
  return /^(ASR_[A-Z_]+)\b/.exec(message)?.[1] ?? null;
}

/** A failure that carries its `ASR_*` code and, for a window, where in the
 * lecture it happened. The dialog words it; the message stays as a fallback. */
function asrFailure<T>(
  error: unknown,
  signal: AbortSignal | undefined,
  window?: { startMs: number; endMs: number },
): CommandResult<T> {
  const message = error instanceof Error ? error.message : String(error);
  if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
    return fail('cancelled', 'cancelled');
  }
  return fail('storage_failed', message, { asrCode: asrCode(message), window });
}

export function isAudioAttachment(attachment: Pick<Attachment, 'name'>): boolean {
  return attachmentPreviewKind(attachment.name, '') === 'audio';
}

/** The languages the engine can use now, in order of preference. */
async function usableLanguages(engine: AsrEngine): Promise<AsrLanguage[]> {
  if (engine.id !== 'apple-speech') return LANGUAGES;
  const status = await asr.appleStatus(
    LANGUAGES.map((language) => APPLE_LOCALES[language]),
  );
  return LANGUAGES.filter((language) =>
    status.languages.some(
      (entry) => entry.locale === APPLE_LOCALES[language] && entry.status === 'installed',
    ),
  );
}

/**
 * The lecture's vocabulary: accepted course terms, the lecture note's own
 * words and those of the slides beside it, the course's harvest. Empty when the student turned it off or the
 * engine takes no hints — the correction pass then has nothing to go on
 * either, which is the point of the switch.
 */
async function lectureTerms(
  note: Note,
  engine: AsrEngine,
  wanted: boolean,
  signal?: AbortSignal,
): Promise<LectureTerm[]> {
  if (!wanted || !engine.capabilities().vocabulary) return [];
  const [curated, course, slides] = await Promise.all([
    note.courseId ? library.listCourseTerms(note.courseId).catch(() => []) : [],
    note.courseId
      ? loadCourseVocabulary(note.courseId).catch(() => null)
      : Promise.resolve(null),
    library
      .listAttachments(note.id)
      .then((attachments) => slideTexts(noteUnits(note.doc), attachments, signal))
      .catch(() => null),
  ]);
  return lectureVocabulary({
    curated,
    note,
    harvested: course?.harvested ?? [],
    slides: slides?.texts.values(),
  });
}

function heading(text: string): DocNode {
  return { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] };
}

function t(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, options);
}

/** Hosted windows sent at once. The provider bills the minutes either way; the
 * student waits a third of the time. */
const HOSTED_WINDOWS = 3;

type TranscribedWindow = WindowTranscript & { language: string | null };

/**
 * Every window, up to `width` at a time, in the lecture's order.
 *
 * One retry each: a hosted call can fail for a reason that is gone a second
 * later, and ninety minutes should not be lost to one window's hiccup. A
 * failure also ends the crowd. Those in flight are heard out, then what is
 * left goes one at a time, since too many requests at once may be what failed.
 */
async function transcribeWindows(
  windows: AsrWindow[],
  width: number,
  signal: AbortSignal | undefined,
  transcribe: (
    window: AsrWindow,
    signal: AbortSignal | undefined,
  ) => Promise<{ language: string | null; segments: WindowTranscript['segments'] }>,
  onDone: () => void,
): Promise<CommandResult<TranscribedWindow[]>> {
  const queue = [...windows];
  const results: TranscribedWindow[] = [];
  const failed = new Set<AsrWindow>();
  let lanes = width;
  while (queue.length) {
    let failure: CommandResult<never> | null = null;
    let settled = false;
    const lane = async () => {
      while (!settled) {
        const window = queue.shift();
        if (!window) return;
        if (signal?.aborted) {
          failure = fail('cancelled', 'cancelled');
          return;
        }
        try {
          const { language, segments } = await transcribe(window, signal);
          results.push({ window, segments, language });
          onDone();
        } catch (error) {
          settled = true;
          lanes = 1;
          if (signal?.aborted || failed.has(window)) {
            failure = asrFailure(error, signal, {
              startMs: window.startMs,
              endMs: window.endMs,
            });
          }
          failed.add(window);
          queue.unshift(window);
        }
      }
    };
    await Promise.all(Array.from({ length: lanes }, lane));
    if (failure) return failure;
  }
  return ok(results.sort((a, b) => a.window.index - b.window.index));
}

export async function transcribeAttachmentCommand(
  input: TranscribeInput,
  options: TranscribeOptions = {},
): Promise<CommandResult<TranscriptionOutcome>> {
  const { signal, onProgress } = options;
  // Both want the machine, and a recording's file is still being written.
  if (
    useRecordingStore.getState().status !== 'idle' ||
    useDictationStore.getState().status !== 'idle'
  ) {
    return fail('conflict', 'ASR_RECORDING_BUSY', { asrCode: 'ASR_RECORDING_BUSY' });
  }
  await useEditorStore.getState().flush();
  const note = await library.getNote(input.noteId);
  if (!note) return fail('not_found', `no note ${input.noteId}`);
  const attachment = (await library.listAttachments(note.id)).find(
    (candidate) => candidate.id === input.attachmentId,
  );
  if (!attachment || !isAudioAttachment(attachment)) {
    return fail('not_found', 'ASR_AUDIO_MISSING', { asrCode: 'ASR_AUDIO_MISSING' });
  }

  let engine: AsrEngine;
  try {
    engine = await asrRegistry.resolveConfiguredEngine(input.engineId);
  } catch (error) {
    return asrFailure(error, signal);
  }
  const capabilities = engine.capabilities();

  // The language before the audio: a missing model is known in a moment,
  // and should not cost the student a minute of decoding first.
  let language: AsrLanguage | null = null;
  let candidates: AsrLanguage[] = [];
  if (capabilities.languageHint) {
    try {
      const usable = await usableLanguages(engine);
      candidates = input.language === 'auto' ? usable : [input.language];
      if (input.language !== 'auto' && !usable.includes(input.language)) {
        return fail('not_supported', 'ASR_LANGUAGE_NOT_INSTALLED', {
          asrCode: 'ASR_LANGUAGE_NOT_INSTALLED',
          language: input.language,
        });
      }
      if (!candidates.length) {
        return fail('not_supported', 'ASR_LANGUAGE_NOT_INSTALLED', {
          asrCode: 'ASR_LANGUAGE_NOT_INSTALLED',
        });
      }
    } catch (error) {
      return asrFailure(error, signal);
    }
    if (candidates.length === 1) language = candidates[0]!;
  }
  const vocabulary = await lectureTerms(note, engine, input.useCourseVocabulary, signal);
  const terms = hintTerms(vocabulary, capabilities.maxVocabularyTerms);

  const jobId = newId();
  try {
    onProgress?.({ stage: 'preparing', done: 0, total: 1 });
    let job;
    try {
      job = await asr.prepare({
        jobId,
        assetId: attachment.assetId,
        windowSeconds: capabilities.window.seconds,
        overlapSeconds: capabilities.window.overlapSeconds,
      });
    } catch (error) {
      return asrFailure(error, signal);
    }
    if (signal?.aborted) return fail('cancelled', 'cancelled');

    if (capabilities.languageHint && !language) {
      onProgress?.({ stage: 'language', done: 0, total: 1 });
      try {
        language = engine.detectLanguage
          ? await engine.detectLanguage(job, candidates, signal)
          : candidates[0]!;
      } catch (error) {
        return asrFailure(error, signal);
      }
    }

    const total = job.windows.length;
    onProgress?.({ stage: 'transcribing', done: 0, total, language });
    let done = 0;
    const transcribed = await transcribeWindows(
      job.windows,
      capabilities.local ? 1 : HOSTED_WINDOWS,
      signal,
      (window, stop) =>
        engine.transcribeWindow(job, window, {
          language,
          vocabulary: terms,
          signal: stop,
        }),
      () => {
        done += 1;
        onProgress?.({ stage: 'transcribing', done, total, language });
      },
    );
    if (!transcribed.ok) return transcribed;
    const results = transcribed.value;
    // The first window that knew, in the lecture's order rather than the
    // order the answers came back in.
    const detected =
      language ?? results.find((result) => result.language)?.language ?? null;

    const heard = groupParagraphs(stitchWindows(results));
    // The words the engine hesitated on, checked against the lecture's own.
    await settleRespellings((id) => library.getNote(id));
    const { paragraphs, corrected, respelled } = correctFromVocabulary(
      heard,
      vocabulary,
      respellingRefused,
    );
    if (!paragraphs.length) {
      return fail('not_found', 'ASR_NO_SPEECH', { asrCode: 'ASR_NO_SPEECH' });
    }
    if (signal?.aborted) return fail('cancelled', 'cancelled');
    onProgress?.({ stage: 'writing', done: 0, total: 1, language });

    const written = await writeTranscript(
      note,
      attachment,
      paragraphs,
      input.destination,
      {
        durationMs: job.durationMs,
        language: detected,
        engine,
      },
    );
    if (!written.ok) return written;
    rememberRespellings(written.value.noteId, respelled);
    return ok({
      noteId: written.value.noteId,
      passages: written.value.passages,
      corrected,
      language: detected,
      durationMs: job.durationMs,
    });
  } finally {
    await asr.release(jobId).catch(() => undefined);
  }
}

/** A one-line account of where the text came from, at the top. */
function provenance(
  note: Note,
  meta: { durationMs: number; language: string | null; engine: AsrEngine },
  linkBack: boolean,
): DocNode {
  const language = meta.language?.slice(0, 2);
  const details = [
    formatOffset(meta.durationMs),
    language === 'fr' || language === 'en'
      ? t(`transcription.language.${language}`)
      : null,
    t(`transcription.engineName.${meta.engine.id}`),
  ]
    .filter(Boolean)
    .join(' · ');
  const content: DocNode[] = linkBack
    ? [
        { type: 'text', text: `${t('transcription.provenanceOf')} ` },
        { type: 'wikiLink', attrs: { title: note.title || 'Untitled', noteId: note.id } },
        { type: 'text', text: ` — ${details}` },
      ]
    : [{ type: 'text', text: details }];
  return { type: 'paragraph', content };
}

async function writeTranscript(
  note: Note,
  attachment: Attachment,
  paragraphs: ReturnType<typeof groupParagraphs>,
  destination: TranscriptionDestination,
  meta: { durationMs: number; language: string | null; engine: AsrEngine },
): Promise<CommandResult<{ noteId: string; passages: number }>> {
  if (destination === 'append') {
    // The recording is already on this note: anchor to it as it is.
    const { blocks, passages } = transcriptBlocks(paragraphs, attachment.id);
    const current = await library.getNote(note.id);
    if (!current) return fail('not_found', `no note ${note.id}`);
    const updated = await updateNoteCommand(
      {
        noteId: note.id,
        doc: {
          ...current.doc,
          content: [
            ...current.doc.content,
            heading(t('transcription.heading')),
            provenance(note, meta, false),
            ...blocks,
          ],
        },
      },
      AI,
    );
    if (!updated.ok) return updated;
    await useEditorStore.getState().openNote(note.id);
    return ok({ noteId: note.id, passages });
  }

  // The player draws markers only for recordings on the open note, so the
  // transcript gets its own attachment row for the same bytes — and its
  // anchors must name *that* row, minted before the note exists (plan T12).
  const copyId = newId();
  const { blocks, passages } = transcriptBlocks(paragraphs, copyId);
  const tag = await ensureTagCommand({ name: 'transcript', namespace: 'type' }, AI);
  const created = await createNoteCommand(
    {
      title: t('transcription.noteTitle', {
        title: note.title || t('noteList.untitled'),
      }),
      courseId: note.courseId,
      sectionId: note.sectionId,
      tagIds: tag.ok ? [tag.value.id] : [],
      doc: { type: 'doc', content: [provenance(note, meta, true), ...blocks] },
    },
    AI,
  );
  if (!created.ok) return created;
  const copied = await copyAttachmentCommand(attachment, created.value.id, copyId);
  if (!copied.ok) return copied;
  await syncLibrary('tags');
  return ok({ noteId: created.value.id, passages });
}

/**
 * The transcript of the lecture a note's recording belongs to, if one exists:
 * a note that links here and holds the same audio (plan T12 — matched by
 * asset, since the transcript's copy has its own attachment id).
 */
export async function findTranscriptCommand(
  noteId: string,
  assetId: string,
): Promise<{ noteId: string; attachmentId: string } | null> {
  const backlinks = await library.listBacklinks(noteId).catch(() => []);
  for (const link of backlinks) {
    const attachments = await library.listAttachments(link.sourceId).catch(() => []);
    const match = attachments.find((attachment) => attachment.assetId === assetId);
    if (match) return { noteId: link.sourceId, attachmentId: match.id };
  }
  return null;
}

// -- Live text (1.6, off by default) ------------------------------------------

export interface WriteLiveTranscriptInput {
  noteId: string;
  /** The kept recording: its id is the one the live session ran under. */
  attachmentId: string;
  finals: LiveFinal[];
  language: AsrLanguage;
  durationMs: number;
  useCourseVocabulary: boolean;
}

/**
 * The finals of a live session as the transcript note, through the same
 * writer, paragraphs, vocabulary pass and review highlights as a batch
 * transcription. Nothing about the result says "live" except provenance:
 * *Transcribe again* replaces it like any other.
 */
export async function writeLiveTranscriptCommand(
  input: WriteLiveTranscriptInput,
): Promise<CommandResult<TranscriptionOutcome>> {
  const note = await library.getNote(input.noteId);
  if (!note) return fail('not_found', `no note ${input.noteId}`);
  const attachment = (await library.listAttachments(note.id)).find(
    (candidate) => candidate.id === input.attachmentId,
  );
  if (!attachment) {
    return fail('not_found', 'ASR_AUDIO_MISSING', { asrCode: 'ASR_AUDIO_MISSING' });
  }
  const engine = asrRegistry.get('apple-speech');
  const vocabulary = await lectureTerms(note, engine, input.useCourseVocabulary);
  const heard = groupParagraphs(
    input.finals.map(({ start, end, text, words }) => ({ start, end, text, words })),
  );
  await settleRespellings((id) => library.getNote(id));
  const { paragraphs, corrected, respelled } = correctFromVocabulary(
    heard,
    vocabulary,
    respellingRefused,
  );
  if (!paragraphs.length) {
    return fail('not_found', 'ASR_NO_SPEECH', { asrCode: 'ASR_NO_SPEECH' });
  }
  const written = await writeTranscript(note, attachment, paragraphs, 'new-note', {
    durationMs: input.durationMs,
    language: input.language,
    engine,
  });
  if (!written.ok) return written;
  rememberRespellings(written.value.noteId, respelled);
  return ok({
    noteId: written.value.noteId,
    passages: written.value.passages,
    corrected,
    language: input.language,
    durationMs: input.durationMs,
  });
}
