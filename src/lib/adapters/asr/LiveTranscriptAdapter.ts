/**
 * Live transcription while a lecture is recorded (1.6, off by default):
 * `notabene-speech live` behind `src-tauri/src/asr/live.rs`. On-device only —
 * there is no hosted live engine, by decision.
 */
import type { LiveTranscriptEvent, SavedLiveTranscript } from '@/lib/schema/transcript';

export interface LiveTranscriptRequest {
  /** The recording this text belongs to; its file sits beside the audio. */
  recordingId: string;
  /** `fr-FR`, `en-US`. Never automatic: live text needs a language up front. */
  locale: string;
  /** The course's accepted terms, so its jargon is spelled its way. */
  context: string[];
  onEvent(event: LiveTranscriptEvent): void;
}

export interface LiveTranscriptSession {
  /** 16 kHz mono signed 16-bit little-endian PCM, at most 64,000 bytes. */
  send(pcm: Uint8Array): Promise<void>;
  /** End of input. Resolves when the last words are in, or rejects with the
   *  helper's named failure. */
  stop(): Promise<void>;
  /** Kill it now. */
  cancel(): void;
  /** Settles when the helper ends, however it ends. */
  done: Promise<void>;
}

export interface LiveTranscriptAdapter {
  supported(): boolean;
  start(request: LiveTranscriptRequest): LiveTranscriptSession;
  /** The finals written beside a recording — for one recovered after a crash. */
  transcript(recordingId: string): Promise<SavedLiveTranscript>;
  /** Recordings whose audio was kept but whose text never reached a note. */
  unwritten(): Promise<string[]>;
  /** Forget them, once they are in a note or were declined. */
  discard(recordingId: string): Promise<void>;
}

export const unavailableLiveTranscriptAdapter: LiveTranscriptAdapter = {
  supported: () => false,
  start() {
    throw new Error('ASR_UNSUPPORTED');
  },
  transcript: async () => ({ noteId: null, locale: null, finals: [] }),
  unwritten: async () => [],
  discard: async () => undefined,
};
