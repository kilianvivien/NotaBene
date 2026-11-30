/**
 * Live text while a lecture is recorded (1.6, **off by default**: the
 * owner's microphone checks and battery spike decide whether it ever is on).
 *
 * The feed sits between the recorder's 16 kHz tap and `notabene-speech live`.
 * It buffers the first seconds while the helper starts — so the helper's zero
 * is the encoder's zero — then sends quarter-second frames, a bounded number
 * in flight. Anything going wrong ends *live text* and says so in the strip;
 * the recording carries on untouched, nothing restarts it, and there is no
 * hosted fallback. At Stop the finals become the transcript note through the
 * same writer a batch transcription uses.
 */
import {
  library,
  liveTranscriber,
  APPLE_LOCALES,
  type AsrLanguage,
} from '@/lib/adapters';
import { pcm16 } from '@/lib/adapters/asr/mediaDictationAdapter';
import type { LiveTranscriptSession } from '@/lib/adapters/asr/LiveTranscriptAdapter';
import i18n from '@/lib/i18n';
import type { LiveFinal } from '@/lib/schema/transcript';
import { useLiveTranscriptStore } from '@/lib/state/liveTranscriptStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import {
  asrCode,
  findTranscriptCommand,
  writeLiveTranscriptCommand,
} from './transcriptionCommands';
import { fail, ok, type CommandResult } from './types';

/** A quarter second at 16 kHz. */
const FRAME_SAMPLES = 4_000;
/** What may wait for the helper to start: thirty seconds of audio. */
const MAX_BUFFERED_SAMPLES = 30 * 16_000;
/** Frames sent and not yet acknowledged. Past this the helper is behind. */
const MAX_IN_FLIGHT = 32;
/** What draining may take in all. The helper's own deadline is ten seconds;
 * this is for when not even that answers. Stop must always end. */
const FINISH_MS = 20_000;
const LANGUAGE_KEY = 'notabene.liveLanguage.';

export function liveTranscriptWanted(): boolean {
  return (
    useSettingsStore.getState().settings.recording.transcription.live &&
    liveTranscriber.supported()
  );
}

/** Remember the language a course's lectures were transcribed in. A viewer
 * convenience in `localStorage`, never library data. */
export function rememberLiveLanguage(
  courseId: string | null,
  language: AsrLanguage,
): void {
  if (!courseId) return;
  try {
    localStorage.setItem(`${LANGUAGE_KEY}${courseId}`, language);
  } catch {
    // Storage blocked: the next lecture falls back to the app's language.
  }
}

/**
 * The language live text listens in. *Automatic* is not offered live — the
 * recogniser needs one before the first word — so it is the setting's when
 * that names one, else the course's last used, else the app's own.
 */
export function liveLanguage(courseId: string | null): AsrLanguage {
  const setting = useSettingsStore.getState().settings.recording.transcription.language;
  if (setting === 'fr' || setting === 'en') return setting;
  try {
    const remembered = courseId
      ? localStorage.getItem(`${LANGUAGE_KEY}${courseId}`)
      : null;
    if (remembered === 'fr' || remembered === 'en') return remembered;
  } catch {
    // Fall through.
  }
  return i18n.language.startsWith('fr') ? 'fr' : 'en';
}

/** What live text needs from the lecture note before the microphone opens:
 * its course (for the language) and the course's accepted terms. */
export async function liveContextFor(
  noteId: string,
): Promise<{ courseId: string | null; terms: string[] }> {
  const note = await library.getNote(noteId);
  const courseId = note?.courseId ?? null;
  const terms = courseId ? await library.listCourseTerms(courseId).catch(() => []) : [];
  return {
    courseId,
    terms: terms
      .filter((term) => term.status === 'accepted' && term.term.length <= 100)
      .slice(0, 100)
      .map((term) => term.term),
  };
}

export interface LiveFeed {
  /** From the recorder's tap. */
  push(samples: Float32Array): void;
  /** The tap itself failed. */
  tapFailed(error: unknown): void;
  /** The recording is running: start the helper and send what is buffered. */
  connect(recordingId: string, noteId: string, context: string[]): void;
  /** Stop after the recording has: drain the last words. Never throws. */
  finish(): Promise<LiveFinal[]>;
  cancel(): void;
  readonly language: AsrLanguage;
}

export function createLiveFeed(courseId: string | null): LiveFeed {
  const store = useLiveTranscriptStore.getState;
  const language = liveLanguage(courseId);
  let session: LiveTranscriptSession | null = null;
  let stopped = false;
  let failed = false;
  let failure = '';
  let startedId: string | null = null;
  let pending: Float32Array[] = [];
  let pendingSamples = 0;
  let frame = new Float32Array(FRAME_SAMPLES);
  let filled = 0;
  let inFlight = 0;
  let queue: Promise<void> = Promise.resolve();
  const finals: LiveFinal[] = [];

  const fail = (error: unknown) => {
    if (failed || stopped) return;
    failed = true;
    session?.cancel();
    const message = error instanceof Error ? error.message : String(error);
    failure = asrCode(message) ?? 'ASR_LIVE_FAILED';
    store().failed(failure);
  };

  /** Everything heard, from the file beside the audio: the last results can
   * still be on their way over the channel when the helper has ended, and
   * after a failure only the file has the words it had not decided on. */
  const heard = async (): Promise<LiveFinal[]> => {
    if (!startedId) return finals;
    try {
      const saved = await liveTranscriber.transcript(startedId);
      return saved.finals.length >= finals.length ? saved.finals : finals;
    } catch {
      return finals;
    }
  };

  const send = (samples: Float32Array) => {
    if (!session || failed) return;
    if (++inFlight > MAX_IN_FLIGHT) {
      fail(new Error('ASR_LIVE_BACKPRESSURE'));
      return;
    }
    const bytes = pcm16(samples);
    const current = session;
    queue = queue
      .then(() => (failed ? undefined : current.send(bytes)))
      .catch(fail)
      .finally(() => {
        inFlight -= 1;
      });
  };

  const accept = (samples: Float32Array) => {
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(FRAME_SAMPLES - filled, samples.length - offset);
      frame.set(samples.subarray(offset, offset + take), filled);
      filled += take;
      offset += take;
      if (filled === FRAME_SAMPLES) {
        send(frame);
        frame = new Float32Array(FRAME_SAMPLES);
        filled = 0;
      }
    }
  };

  return {
    language,
    push(samples) {
      if (failed || stopped) return;
      if (!session) {
        pendingSamples += samples.length;
        if (pendingSamples > MAX_BUFFERED_SAMPLES) {
          fail(new Error('ASR_LIVE_TIMEOUT'));
          return;
        }
        pending.push(samples.slice());
        return;
      }
      accept(samples);
    },
    tapFailed(error) {
      fail(
        error instanceof Error && asrCode(error.message)
          ? error
          : new Error('ASR_LIVE_TAP'),
      );
    },
    connect(recordingId, noteId, context) {
      if (stopped) return;
      store().begin(recordingId, noteId);
      if (failed) {
        // The tap opens before the recording has an id, so a tap that failed
        // has had no strip to say so in until now.
        store().failed(failure);
        return;
      }
      startedId = recordingId;
      try {
        session = liveTranscriber.start({
          recordingId,
          locale: APPLE_LOCALES[language],
          context,
          onEvent(event) {
            if (event.type === 'ready') store().ready();
            else if (event.type === 'volatile') store().heard(event.text);
            else if (event.type === 'retract') store().heard(null);
            else {
              finals.push(event);
              store().final(event);
            }
          },
        });
      } catch (error) {
        fail(error);
        return;
      }
      session.done.catch(fail);
      const buffered = pending;
      pending = [];
      pendingSamples = 0;
      for (const samples of buffered) accept(samples);
    },
    async finish() {
      if (stopped) return finals;
      if (failed || !session) {
        stopped = true;
        return heard();
      }
      const current = session;
      store().finishing();
      if (filled) send(frame.subarray(0, filled));
      try {
        await within(
          queue.then(() => current.stop()),
          FINISH_MS,
        );
      } catch (error) {
        fail(error);
      }
      stopped = true;
      return heard();
    },
    cancel() {
      stopped = true;
      session?.cancel();
      store().clear();
    },
  };
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('ASR_LIVE_DRAIN')), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * The live finals of a kept recording, as its transcript note. Called after
 * the attachment exists. The text file beside the audio is forgotten only
 * once the note is written: until then a crash still offers it back.
 */
export async function keepLiveTranscriptCommand(input: {
  noteId: string;
  recordingId: string;
  finals: LiveFinal[];
  language: AsrLanguage;
  durationMs: number;
}): Promise<CommandResult<{ noteId: string } | null>> {
  if (!input.finals.length) {
    await liveTranscriber.discard(input.recordingId).catch(() => undefined);
    return ok(null);
  }
  const written = await writeLiveTranscriptCommand({
    noteId: input.noteId,
    attachmentId: input.recordingId,
    finals: input.finals,
    language: input.language,
    durationMs: input.durationMs,
    useCourseVocabulary:
      useSettingsStore.getState().settings.recording.transcription.useCourseVocabulary,
  });
  if (!written.ok) {
    // Nothing was said: there is no note to owe it to.
    if (written.message === 'ASR_NO_SPEECH')
      await discardLiveTranscriptCommand(input.recordingId);
    return written;
  }
  const note = await library.getNote(input.noteId);
  rememberLiveLanguage(note?.courseId ?? null, input.language);
  await liveTranscriber.discard(input.recordingId).catch(() => undefined);
  return ok({ noteId: written.value.noteId });
}

/** After a crash: the text saved beside a recovered recording. */
export async function recoverLiveTranscriptCommand(input: {
  noteId: string;
  recordingId: string;
}): Promise<CommandResult<{ noteId: string } | null>> {
  let finals: LiveFinal[];
  let locale: string | null;
  try {
    ({ finals, locale } = await liveTranscriber.transcript(input.recordingId));
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  const note = await library.getNote(input.noteId);
  const last = finals.at(-1);
  return keepLiveTranscriptCommand({
    ...input,
    finals,
    language: languageOf(locale) ?? liveLanguage(note?.courseId ?? null),
    durationMs: last ? Math.round(last.end * 1000) : 0,
  });
}

function languageOf(locale: string | null): AsrLanguage | null {
  const language = locale?.slice(0, 2);
  return language === 'fr' || language === 'en' ? language : null;
}

/**
 * At launch: text the student already asked to keep, whose audio is on its
 * note but which never got there — the app quit, or the write failed, in
 * between. Nobody is asked again. What cannot be written yet stays for the
 * next launch; what has nowhere to go (its recording was deleted, or it was
 * written after all) is forgotten.
 */
export function resumeLiveTranscriptsCommand(): Promise<number> {
  // Asked twice at once (a remount), it must not write two notes.
  resuming ??= resumeUnwritten().finally(() => {
    resuming = null;
  });
  return resuming;
}

let resuming: Promise<number> | null = null;

async function resumeUnwritten(): Promise<number> {
  let written = 0;
  for (const recordingId of await liveTranscriber.unwritten().catch(() => [])) {
    try {
      const { noteId } = await liveTranscriber.transcript(recordingId);
      const note = noteId ? await library.getNote(noteId) : null;
      // Not found may only mean that another library is open. Keep it.
      if (!note || note.trashedAt) continue;
      const attachment = (await library.listAttachments(note.id)).find(
        (candidate) => candidate.id === recordingId,
      );
      if (!attachment || (await findTranscriptCommand(note.id, attachment.assetId))) {
        await liveTranscriber.discard(recordingId);
        continue;
      }
      const result = await recoverLiveTranscriptCommand({ noteId: note.id, recordingId });
      if (result.ok && result.value) written += 1;
    } catch {
      // Still on disk, and tried again at the next launch.
    }
  }
  return written;
}

/** Declined with its recording. */
export async function discardLiveTranscriptCommand(recordingId: string): Promise<void> {
  await liveTranscriber.discard(recordingId).catch(() => undefined);
}
