/**
 * Live text while recording (1.6, off by default): the feed between the
 * recorder's tap and the helper, the recording store's use of it, and the
 * transcript it leaves. The helper is replaced by patching the adapter object
 * — the same way the e2e specs fake it — so no test switch ships.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { library, liveTranscriber, recorder } from '@/lib/adapters';
import type {
  LiveTranscriptRequest,
  LiveTranscriptSession,
} from '@/lib/adapters/asr/LiveTranscriptAdapter';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import type { Asset, Attachment } from '@/lib/schema';
import type { LiveFinal } from '@/lib/schema/transcript';
import { useLiveTranscriptStore } from '@/lib/state/liveTranscriptStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import {
  createLiveFeed,
  liveLanguage,
  rememberLiveLanguage,
  resumeLiveTranscriptsCommand,
} from './liveTranscriptCommands';
import { isTranscriptNote } from '@/lib/review/lecture';

const final = (text: string, start: number, confidence = 0.95): LiveFinal => ({
  type: 'final',
  text,
  start,
  end: start + 1,
  words: text.split(' ').map((word, index) => ({
    text: word,
    start: start + index * 0.2,
    end: start + index * 0.2 + 0.2,
    confidence,
  })),
});

/** A helper that records what it was sent and answers on cue. */
function fakeHelper() {
  const sent: Uint8Array[] = [];
  let request: LiveTranscriptRequest | null = null;
  let finish!: () => void;
  let failDone!: (error: unknown) => void;
  const cancel = vi.fn();
  const stop = vi.fn(async () => {
    finish();
  });
  vi.spyOn(liveTranscriber, 'supported').mockReturnValue(true);
  vi.spyOn(liveTranscriber, 'start').mockImplementation((given) => {
    request = given;
    const done = new Promise<void>((resolve, reject) => {
      finish = resolve;
      failDone = reject;
    });
    void done.catch(() => undefined);
    const session: LiveTranscriptSession = {
      done,
      send: async (pcm) => {
        sent.push(pcm);
      },
      stop,
      cancel,
    };
    return session;
  });
  return {
    sent,
    cancel,
    stop,
    event: (...args: Parameters<LiveTranscriptRequest['onEvent']>) =>
      request!.onEvent(...args),
    request: () => request!,
    crash: (code: string) => failDone(new Error(`${code}: gone`)),
  };
}

beforeEach(async () => {
  vi.restoreAllMocks();
  memoryLibraryAdapter.reset();
  localStorage.clear();
  useLiveTranscriptStore.getState().clear();
  await useSettingsStore.getState().update({
    recording: {
      ...useSettingsStore.getState().settings.recording,
      transcription: {
        ...useSettingsStore.getState().settings.recording.transcription,
        language: 'fr',
        live: false,
      },
    },
  });
});

afterEach(() => vi.useRealTimers());

describe('the live feed', () => {
  it('keeps what was heard before the helper started, then sends quarter seconds', async () => {
    const helper = fakeHelper();
    const feed = createLiveFeed(null);
    feed.push(new Float32Array(3_000).fill(0.5));
    expect(liveTranscriber.start).not.toHaveBeenCalled();
    feed.connect('rec-1', 'note-1', ['Calvin']);
    feed.push(new Float32Array(6_000).fill(-0.5));
    await vi.waitFor(() => expect(helper.sent).toHaveLength(2));
    // 9,000 samples: two whole 4,000-sample frames; the rest waits for Stop.
    expect(helper.sent.map((frame) => frame.length)).toEqual([8_000, 8_000]);
    expect(helper.request()).toMatchObject({ recordingId: 'rec-1', locale: 'fr-FR' });
    expect(helper.request().context).toEqual(['Calvin']);
    const finals = await feed.finish();
    expect(helper.sent.at(-1)!.length).toBe(2_000);
    expect(helper.stop).toHaveBeenCalledOnce();
    expect(finals).toEqual([]);
  });

  it('shows finals in order and the undecided words apart', () => {
    const helper = fakeHelper();
    const feed = createLiveFeed(null);
    feed.connect('rec-1', 'note-1', []);
    helper.event({ type: 'ready' });
    helper.event({ type: 'volatile', text: 'la photo', start: 0, end: 1 });
    expect(useLiveTranscriptStore.getState()).toMatchObject({
      status: 'live',
      volatile: 'la photo',
    });
    helper.event(final('la photosynthèse', 0));
    expect(useLiveTranscriptStore.getState().volatile).toBeNull();
    expect(useLiveTranscriptStore.getState().finals.map((line) => line.text)).toEqual([
      'la photosynthèse',
    ]);
  });

  it('a helper that dies ends live text with its code and nothing else', async () => {
    const helper = fakeHelper();
    const feed = createLiveFeed(null);
    feed.connect('rec-1', 'note-1', []);
    helper.event(final('avant', 0));
    helper.crash('ASR_LIVE_CRASHED');
    await vi.waitFor(() =>
      expect(useLiveTranscriptStore.getState().status).toBe('failed'),
    );
    expect(useLiveTranscriptStore.getState().failure).toBe('ASR_LIVE_CRASHED');
    // What arrived before is still there, and Stop does not throw.
    expect((await feed.finish()).map((line) => line.text)).toEqual(['avant']);
    expect(liveTranscriber.start).toHaveBeenCalledOnce(); // never restarted
  });

  it('stops rather than queue without bound when the helper falls behind', async () => {
    const helper = fakeHelper();
    vi.mocked(liveTranscriber.start).mockImplementation(() => ({
      done: new Promise(() => {}),
      send: () => new Promise(() => {}), // never acknowledged
      stop: async () => {},
      cancel: helper.cancel,
    }));
    const feed = createLiveFeed(null);
    feed.connect('rec-1', 'note-1', []);
    feed.push(new Float32Array(4_000 * 40));
    expect(useLiveTranscriptStore.getState().failure).toBe('ASR_LIVE_BACKPRESSURE');
    expect(helper.cancel).toHaveBeenCalled();
  });

  it('a tap that fails before the recording has an id is still said', () => {
    fakeHelper();
    const feed = createLiveFeed(null);
    feed.tapFailed(new Error('no worklet'));
    feed.connect('rec-1', 'note-1', []);
    expect(useLiveTranscriptStore.getState()).toMatchObject({
      status: 'failed',
      failure: 'ASR_LIVE_TAP',
      noteId: 'note-1',
    });
    expect(liveTranscriber.start).not.toHaveBeenCalled();
  });

  it('Stop ends even when the helper never answers', async () => {
    const helper = fakeHelper();
    const feed = createLiveFeed(null);
    feed.connect('rec-1', 'note-1', []);
    helper.event(final('avant', 0));
    helper.stop.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    const finishing = feed.finish();
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await finishing).map((line) => line.text)).toEqual(['avant']);
    expect(useLiveTranscriptStore.getState().failure).toBe('ASR_LIVE_DRAIN');
    expect(helper.cancel).toHaveBeenCalled();
  });

  it('takes what was said from the file, which the channel may lag behind', async () => {
    const helper = fakeHelper();
    vi.spyOn(liveTranscriber, 'transcript').mockResolvedValue({
      noteId: 'note-1',
      locale: 'fr-FR',
      finals: [final('un', 0), final('deux', 2)],
    });
    const feed = createLiveFeed(null);
    feed.connect('rec-1', 'note-1', []);
    helper.event(final('un', 0));
    expect((await feed.finish()).map((line) => line.text)).toEqual(['un', 'deux']);
  });

  it('takes back undecided words that came to nothing', () => {
    const helper = fakeHelper();
    createLiveFeed(null).connect('rec-1', 'note-1', []);
    helper.event({ type: 'ready' });
    helper.event({ type: 'volatile', text: 'C’', start: 0, end: 1 });
    helper.event({ type: 'retract' });
    expect(useLiveTranscriptStore.getState().volatile).toBeNull();
  });

  it('never listens in "automatic": the setting, else the course’s last, else the app’s', async () => {
    expect(liveLanguage('course-1')).toBe('fr');
    await useSettingsStore.getState().update({
      recording: {
        ...useSettingsStore.getState().settings.recording,
        transcription: {
          ...useSettingsStore.getState().settings.recording.transcription,
          language: 'auto',
        },
      },
    });
    rememberLiveLanguage('course-1', 'en');
    expect(liveLanguage('course-1')).toBe('en');
    expect(['fr', 'en']).toContain(liveLanguage('course-2'));
  });
});

describe('recording with live text', () => {
  function fakeRecorder() {
    const start = vi.spyOn(recorder, 'start').mockImplementation(async (request) => ({
      id: request.id,
      mime: 'audio/mp4',
      startedAt: Date.now(),
      stop: async () => {
        return { id: 'a'.repeat(64), mime: 'audio/mp4', bytes: 10 } as Asset;
      },
      cancel: async () => undefined,
    }));
    vi.spyOn(recorder, 'supported').mockReturnValue(true);
    return start;
  }

  it('changes nothing about recording when it is off', async () => {
    const start = fakeRecorder();
    vi.spyOn(liveTranscriber, 'start');
    const note = memoryLibraryAdapter.seedNote({ title: 'Cours' });
    await useRecordingStore.getState().start(note.id, 'Cours');
    expect(start.mock.calls[0]![0]).not.toHaveProperty('onPcm');
    expect(start.mock.calls[0]![0]).not.toHaveProperty('onPcmFailure');
    expect(liveTranscriber.start).not.toHaveBeenCalled();
    await useRecordingStore.getState().cancel();
  });

  it('when on, taps the recording and leaves the finals as its transcript note', async () => {
    await useSettingsStore.getState().update({
      recording: {
        ...useSettingsStore.getState().settings.recording,
        transcription: {
          ...useSettingsStore.getState().settings.recording.transcription,
          live: true,
        },
      },
    });
    const start = fakeRecorder();
    const helper = fakeHelper();
    const discard = vi.spyOn(liveTranscriber, 'discard').mockResolvedValue();
    const note = memoryLibraryAdapter.seedNote({ title: 'Cours 5' });

    await useRecordingStore.getState().start(note.id, 'Cours 5');
    const request = start.mock.calls[0]![0];
    expect(typeof request.onPcm).toBe('function');
    request.onPcm!(new Float32Array(4_000));
    helper.event({ type: 'ready' });
    helper.event(final('Le cycle de Calvin fixe le carbone.', 1, 0.3));
    helper.event(final('Ce sera à l’examen.', 61));

    await useRecordingStore.getState().stop();
    await vi.waitFor(async () => {
      const notes = await library.queryNotes({ scope: 'all', limit: 50 });
      expect(notes).toHaveLength(2);
    });
    const notes = await library.queryNotes({ scope: 'all', limit: 50 });
    const transcript = (await library.getNote(notes.find((n) => n.id !== note.id)!.id))!;
    expect(isTranscriptNote(transcript.doc)).toBe(true);
    expect(transcript.plainText).toContain('Le cycle de Calvin fixe le carbone.');
    // The same writer: anchors on the paragraphs, doubtful words highlighted.
    const json = JSON.stringify(transcript.doc);
    expect(json).toContain('"audioAnchor"');
    expect(json).toContain('highlight');
    expect(discard).toHaveBeenCalledWith(request.id);
    expect(useLiveTranscriptStore.getState().status).toBe('off');
  });

  it('records even when the lecture’s course cannot be read', async () => {
    const { settings, update } = useSettingsStore.getState();
    await update({
      recording: {
        ...settings.recording,
        transcription: { ...settings.recording.transcription, live: true },
      },
    });
    fakeRecorder();
    fakeHelper();
    const note = memoryLibraryAdapter.seedNote({ title: 'Cours' });
    vi.spyOn(library, 'listCourseTerms').mockRejectedValue(new Error('io'));
    vi.spyOn(library, 'getNote').mockRejectedValueOnce(new Error('io'));
    const started = await useRecordingStore.getState().start(note.id, 'Cours');
    expect(started.ok).toBe(true);
    expect(useRecordingStore.getState().status).toBe('recording');
    await useRecordingStore.getState().cancel();
  });
});

describe('text whose audio was kept but which never reached its note', () => {
  async function kept(attached = true) {
    const note = memoryLibraryAdapter.seedNote({ title: 'Cours 6' });
    const attachment: Attachment = {
      id: 'rec-9',
      noteId: note.id,
      assetId: 'b'.repeat(64),
      name: 'Cours.m4a',
      createdAt: '2026-11-27T08:00:00.000Z',
      annotations: [],
      url: null,
      fetchedAt: null,
      importedAnnotationKeys: [],
    };
    if (attached) await memoryLibraryAdapter.upsertAttachment(attachment);
    vi.spyOn(liveTranscriber, 'unwritten').mockResolvedValue(['rec-9']);
    vi.spyOn(liveTranscriber, 'transcript').mockResolvedValue({
      noteId: note.id,
      locale: 'en-US',
      finals: [final('The Calvin cycle fixes carbon.', 1)],
    });
    return vi.spyOn(liveTranscriber, 'discard').mockResolvedValue();
  }

  it('is written at the next launch, once', async () => {
    const discard = await kept();
    const both = [resumeLiveTranscriptsCommand(), resumeLiveTranscriptsCommand()];
    expect(await Promise.all(both)).toEqual([1, 1]);
    expect(discard).toHaveBeenCalledWith('rec-9');
    expect(await resumeLiveTranscriptsCommand()).toBe(0);
    expect(await library.queryNotes({ scope: 'all', limit: 9 })).toHaveLength(2);
  });

  it('is forgotten with its recording', async () => {
    const discard = await kept(false);
    expect(await resumeLiveTranscriptsCommand()).toBe(0);
    expect(discard).toHaveBeenCalledWith('rec-9');
  });

  it('waits when its note is not in this library', async () => {
    const discard = await kept();
    vi.spyOn(library, 'getNote').mockResolvedValue(null);
    expect(await resumeLiveTranscriptsCommand()).toBe(0);
    expect(discard).not.toHaveBeenCalled();
  });
});
