/**
 * What the live strip shows while a lecture is recorded (1.6, off by
 * default). A read cache of the helper's events, never a source of truth: the
 * finals are also on disk beside the audio (`asr/live.rs`), and the recording
 * itself is what *Transcribe again* reads.
 */
import { create } from 'zustand';
import type { LiveFinal } from '@/lib/schema/transcript';

export type LiveStatus = 'off' | 'starting' | 'live' | 'finishing' | 'failed';

interface LiveTranscriptState {
  recordingId: string | null;
  /** The lecture note the strip belongs to. */
  noteId: string | null;
  status: LiveStatus;
  finals: LiveFinal[];
  /** The words still being decided, shown muted after the last final. */
  volatile: string | null;
  /** `ASR_*`, translated at the surface. */
  failure: string | null;
  begin(recordingId: string, noteId: string): void;
  ready(): void;
  heard(text: string | null): void;
  final(line: LiveFinal): void;
  finishing(): void;
  failed(code: string): void;
  clear(): void;
}

const OFF = {
  recordingId: null,
  noteId: null,
  status: 'off' as const,
  finals: [],
  volatile: null,
  failure: null,
};

export const useLiveTranscriptStore = create<LiveTranscriptState>((set, get) => ({
  ...OFF,
  begin(recordingId, noteId) {
    set({ ...OFF, recordingId, noteId, status: 'starting' });
  },
  ready() {
    if (get().status === 'starting') set({ status: 'live' });
  },
  heard(text) {
    if (get().status === 'live') set({ volatile: text });
  },
  final(line) {
    if (get().status === 'off') return;
    set((state) => ({ finals: [...state.finals, line], volatile: null }));
  },
  finishing() {
    if (get().status === 'live' || get().status === 'starting')
      set({ status: 'finishing' });
  },
  failed(code) {
    if (get().status === 'off') return;
    set({ status: 'failed', failure: code, volatile: null });
  },
  clear() {
    set(OFF);
  },
}));
