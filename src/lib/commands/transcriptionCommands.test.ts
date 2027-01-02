import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  asr,
  asrRegistry,
  documentImporter,
  library,
  type AsrEngine,
  type AsrEngineCapabilities,
  type AsrJob,
} from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { parseAudioAnchor } from '@/lib/recording/anchors';
import type { Attachment, DocNode } from '@/lib/schema';
import { useRecordingStore } from '@/lib/state/recordingStore';
import {
  asrCode,
  findTranscriptCommand,
  transcribeAttachmentCommand,
  type TranscribeInput,
} from './transcriptionCommands';

const JOB: AsrJob = {
  jobId: 'job',
  durationMs: 1_203_000,
  windows: [
    { index: 0, startMs: 0, endMs: 603_000 },
    { index: 1, startMs: 600_000, endMs: 1_203_000 },
  ],
};

const HOSTED: AsrEngineCapabilities = {
  local: false,
  window: { seconds: 600, overlapSeconds: 3 },
  parallel: 1,
  wordTimestamps: false,
  confidences: false,
  languageHint: false,
  vocabulary: 'context-bias',
  maxVocabularyTerms: 100,
  provider: 'mistral',
};

function fakeEngine(
  transcribe: AsrEngine['transcribeWindow'],
  capabilities: AsrEngineCapabilities = HOSTED,
): AsrEngine {
  return {
    id: 'mistral-api',
    capabilities: () => capabilities,
    status: async () => ({ kind: 'ready' }),
    transcribeWindow: transcribe,
  };
}

const sentence = (text: string, start: number) => ({
  segments: [{ start, end: start + 4, text, words: [] }],
  language: 'fr',
});

async function lecture(): Promise<{ input: TranscribeInput; attachment: Attachment }> {
  const note = memoryLibraryAdapter.seedNote({ title: 'Cours 4' });
  const attachment: Attachment = {
    id: 'rec-1',
    noteId: note.id,
    assetId: 'a'.repeat(64),
    name: 'Cours.m4a',
    createdAt: '2026-09-28T08:00:00.000Z',
    annotations: [],
    url: null,
    fetchedAt: null,
    importedAnnotationKeys: [],
  };
  await memoryLibraryAdapter.upsertAttachment(attachment);
  return {
    attachment,
    input: {
      noteId: note.id,
      attachmentId: attachment.id,
      engineId: 'mistral-api',
      language: 'auto',
      destination: 'new-note',
      useCourseVocabulary: true,
    },
  };
}

function anchors(content: DocNode[]) {
  return content
    .map((node) => parseAudioAnchor(node.attrs?.audioAnchor))
    .filter((anchor) => anchor !== null);
}

beforeEach(() => {
  memoryLibraryAdapter.reset();
  vi.restoreAllMocks();
  useRecordingStore.setState({ status: 'idle' });
  vi.spyOn(asr, 'prepare').mockResolvedValue(JOB);
  vi.spyOn(asr, 'release').mockResolvedValue();
});

describe('transcribeAttachmentCommand', () => {
  it('writes a transcript note whose paragraphs play the copy of the recording', async () => {
    const { input, attachment } = await lecture();
    const engine = fakeEngine(async (_job, window) =>
      window.index === 0
        ? sentence('Bonjour à tous.', 10)
        : sentence('Fin du cours.', 100),
    );
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(engine);
    const progress: number[] = [];

    const result = await transcribeAttachmentCommand(input, {
      onProgress: ({ stage, done }) => {
        if (stage === 'transcribing') progress.push(done);
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(progress).toEqual([0, 1, 2]);
    const transcript = await library.getNote(result.value.noteId);
    expect(transcript?.title).toContain('Cours 4');
    const [copy] = await library.listAttachments(result.value.noteId);
    expect(copy?.assetId).toBe(attachment.assetId);
    // The copy has its own id, and the anchors name it (plan T12).
    expect(copy?.id).not.toBe(attachment.id);
    expect(anchors(transcript!.doc.content)).toEqual([
      { recordingId: copy!.id, offsetMs: 10_000 },
      { recordingId: copy!.id, offsetMs: 700_000 },
    ]);
    expect(asr.release).toHaveBeenCalledWith(expect.any(String));
    // Found again from the lecture note by the shared audio.
    expect(await findTranscriptCommand(input.noteId, attachment.assetId)).toEqual({
      noteId: result.value.noteId,
      attachmentId: copy!.id,
    });
  });

  it('appends under a heading, anchored to the recording already there', async () => {
    const { input } = await lecture();
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(async () => sentence('Bonjour.', 1)),
    );

    const result = await transcribeAttachmentCommand({ ...input, destination: 'append' });

    expect(result.ok && result.value.noteId).toBe(input.noteId);
    const note = await library.getNote(input.noteId);
    expect(note!.doc.content.some((node) => node.type === 'heading')).toBe(true);
    expect(anchors(note!.doc.content)[0]?.recordingId).toBe('rec-1');
  });

  it('retries a failed window once, then fails naming where in the lecture', async () => {
    const { input } = await lecture();
    const transcribe = vi.fn(async (_job: AsrJob, window: { index: number }) => {
      if (window.index === 1) throw new Error('ASR_API_ERROR: 503 overloaded');
      return sentence('Bonjour.', 1);
    });
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(transcribe),
    );

    const result = await transcribeAttachmentCommand(input);

    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.details).toMatchObject({
      asrCode: 'ASR_API_ERROR',
      window: { startMs: 600_000, endMs: 1_203_000 },
    });
    expect(asr.release).toHaveBeenCalled();
    // Nothing written for a failed job.
    expect((await library.queryNotes({ scope: 'live' })).length).toBe(1);
  });

  const windows = (count: number): AsrJob => ({
    jobId: 'job',
    durationMs: count * 600_000,
    windows: Array.from({ length: count }, (_, index) => ({
      index,
      startMs: index * 600_000,
      endMs: (index + 1) * 600_000,
    })),
  });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('sends a hosted engine three windows at once and keeps the lecture in order', async () => {
    const { input } = await lecture();
    vi.spyOn(asr, 'prepare').mockResolvedValue(windows(5));
    let open = 0;
    let most = 0;
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(
        async (_job, { index }) => {
          most = Math.max(most, ++open);
          await wait(index === 0 ? 20 : 2); // The first answers last.
          open -= 1;
          return sentence(`Partie ${index}.`, 10);
        },
        { ...HOSTED, parallel: 3 },
      ),
    );
    const progress: number[] = [];
    const result = await transcribeAttachmentCommand(input, {
      onProgress: ({ stage, done }) => {
        if (stage === 'transcribing') progress.push(done);
      },
    });
    expect(most).toBe(3);
    expect(progress).toEqual([0, 1, 2, 3, 4, 5]);
    const note = await library.getNote(result.ok ? result.value.noteId : '');
    expect(note!.plainText.match(/Partie \d/g)).toEqual(
      [0, 1, 2, 3, 4].map((index) => `Partie ${index}`),
    );
  });

  it('waits its turn when the provider says too many at once', async () => {
    const { input } = await lecture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let refused = 0;
      vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
        fakeEngine(async (_job, { index }) => {
          if (index === 1 && refused < 3) {
            refused += 1;
            throw new Error('ASR_API_ERROR: 429 Requests rate limit exceeded');
          }
          return sentence(`Partie ${index}.`, 10);
        }),
      );
      const running = transcribeAttachmentCommand(input);
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await running).ok).toBe(true);
      expect(refused).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the windows in flight when one fails for good, naming that one', async () => {
    const { input } = await lecture();
    vi.spyOn(asr, 'prepare').mockResolvedValue(windows(6));
    const started = new Set<number>();
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(
        async (_job, { index }, { signal }) => {
          started.add(index);
          if (index === 1) throw new Error('ASR_API_ERROR: 500 broken');
          await new Promise((resolve) => signal!.addEventListener('abort', resolve));
          throw new DOMException('cancelled', 'AbortError');
        },
        { ...HOSTED, parallel: 3 },
      ),
    );
    const result = await transcribeAttachmentCommand(input);
    expect(result).toMatchObject({
      ok: false,
      details: { asrCode: 'ASR_API_ERROR', window: { startMs: 600_000 } },
    });
    expect([...started]).toEqual([0, 1, 2]);
  });

  it('stops between windows on cancel and writes nothing', async () => {
    const { input } = await lecture();
    const controller = new AbortController();
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(async () => {
        controller.abort();
        return sentence('Bonjour.', 1);
      }),
    );

    const result = await transcribeAttachmentCommand(input, {
      signal: controller.signal,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('cancelled');
    expect((await library.queryNotes({ scope: 'live' })).length).toBe(1);
    expect(asr.release).toHaveBeenCalled();
  });

  it('refuses while a lecture is being recorded', async () => {
    const { input } = await lecture();
    useRecordingStore.setState({ status: 'recording' });
    const result = await transcribeAttachmentCommand(input);
    expect(result.ok).toBe(false);
    expect(asr.prepare).not.toHaveBeenCalled();
  });

  it('never swaps in another engine when the chosen one cannot run', async () => {
    const { input } = await lecture();
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockRejectedValue(
      new Error('ASR_API_KEY_MISSING: connect Mistral AI first'),
    );
    const result = await transcribeAttachmentCommand(input);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.details).toMatchObject({ asrCode: 'ASR_API_KEY_MISSING' });
    expect(asr.prepare).not.toHaveBeenCalled();
  });

  it('asks the on-device engine for the language when there is a choice', async () => {
    const { input } = await lecture();
    const detect = vi.fn(async () => 'en' as const);
    const seen: (string | null)[] = [];
    const engine: AsrEngine = {
      ...fakeEngine(
        async (_job, _window, options) => {
          seen.push(options.language);
          return sentence('Hello.', 1);
        },
        { ...HOSTED, local: true, languageHint: true, provider: null },
      ),
      id: 'apple-speech',
      detectLanguage: detect,
    };
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(engine);
    vi.spyOn(asr, 'appleStatus').mockResolvedValue({
      available: true,
      languages: [
        { locale: 'fr-FR', status: 'installed' },
        { locale: 'en-US', status: 'installed' },
      ],
    });

    const result = await transcribeAttachmentCommand({
      ...input,
      engineId: 'apple-speech',
    });

    expect(result.ok).toBe(true);
    expect(detect).toHaveBeenCalledWith(JOB, ['fr', 'en'], undefined);
    expect(seen).toEqual(['en', 'en']);
  });

  it('says a language is not installed before decoding anything', async () => {
    const { input } = await lecture();
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue({
      ...fakeEngine(async () => sentence('x', 0), { ...HOSTED, languageHint: true }),
      id: 'apple-speech',
    });
    vi.spyOn(asr, 'appleStatus').mockResolvedValue({
      available: true,
      languages: [{ locale: 'fr-FR', status: 'supported' }],
    });
    const result = await transcribeAttachmentCommand({
      ...input,
      engineId: 'apple-speech',
      language: 'fr',
    });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.details).toMatchObject({ asrCode: 'ASR_LANGUAGE_NOT_INSTALLED' });
    expect(asr.prepare).not.toHaveBeenCalled();
  });
});

describe('the lecture vocabulary', () => {
  it('is sent as hints and respells what the engine was unsure of', async () => {
    const { input } = await lecture();
    const note = (await library.getNote(input.noteId))!;
    const typed = 'Les réactions ont lieu dans les thylakoïdes du chloroplaste.';
    await memoryLibraryAdapter.upsertNote({
      ...note,
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: typed }] }],
      },
      plainText: typed,
    });
    const hints: string[][] = [];
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(async (_job, _window, options) => {
        hints.push(options.vocabulary);
        return {
          language: 'fr',
          segments: [
            {
              start: 1,
              end: 3,
              text: 'dans les thyloïdes.',
              words: [
                { text: 'dans', start: 1, end: 1.3, confidence: 0.98 },
                { text: 'les', start: 1.3, end: 1.5, confidence: 0.97 },
                { text: 'thyloïdes.', start: 1.5, end: 2.2, confidence: 0.31 },
              ],
            },
          ],
        };
      }),
    );

    const result = await transcribeAttachmentCommand({ ...input, destination: 'append' });

    expect(hints[0]).toContain('thylakoïdes');
    expect(result.ok && result.value.corrected).toBe(2);
    const text = (await library.getNote(input.noteId))!.plainText;
    expect(text).toContain('les thylakoïdes.');
    expect(text).not.toContain('thyloïdes');
  });

  it('takes the words of the slides this recording was typed beside', async () => {
    const { input, attachment } = await lecture();
    for (const id of ['deck', 'broken'])
      await memoryLibraryAdapter.upsertAttachment({
        ...attachment,
        id,
        assetId: id,
        name: `${id}.pdf`,
      });
    const note = (await library.getNote(input.noteId))!;
    const typed = (text: string, attachmentId: string, page: number, rec = 'rec-1') => ({
      type: 'paragraph',
      attrs: {
        audioAnchor: { recordingId: rec, offsetMs: page * 1000 },
        slideAnchor: { attachmentId, page },
      },
      content: [{ type: 'text', text }],
    });
    await memoryLibraryAdapter.upsertNote({
      ...note,
      doc: {
        type: 'doc',
        content: [
          typed('a', 'deck', 2),
          typed('b', 'broken', 1),
          typed('c', 'deck', 9, 'another-recording'),
        ],
      },
    });
    const read = vi
      .spyOn(documentImporter, 'pdfPageTexts')
      .mockImplementation(async ({ assetId }) => {
        if (assetId === 'broken') throw new Error('unreadable');
        return new Map([[2, 'Le multiplicateur keynésien']]);
      });
    const hints: string[][] = [];
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(async (_job, _window, options) => {
        hints.push(options.vocabulary);
        return sentence('Bonjour.', 1);
      }),
    );
    const result = await transcribeAttachmentCommand(input);
    expect(hints[0]).toEqual(expect.arrayContaining(['multiplicateur', 'keynésien']));
    expect(read.mock.calls.map(([, pages]) => [...pages!])).toEqual(
      expect.arrayContaining([[2], [1]]),
    );
    expect(result.ok && result.value.slidesUnread).toBe(1);
  });

  it('is not used when the student turned course vocabulary off', async () => {
    const { input } = await lecture();
    const hints: string[][] = [];
    vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(
      fakeEngine(async (_job, _window, options) => {
        hints.push(options.vocabulary);
        return sentence('Bonjour.', 1);
      }),
    );
    await transcribeAttachmentCommand({ ...input, useCourseVocabulary: false });
    expect(hints.every((list) => list.length === 0)).toBe(true);
  });
});

describe('asrCode', () => {
  it('reads the code a failure starts with', () => {
    expect(asrCode('ASR_APPLE_LANGUAGE_NOT_INSTALLED: fr-FR')).toBe(
      'ASR_APPLE_LANGUAGE_NOT_INSTALLED',
    );
    expect(asrCode('network down')).toBeNull();
  });
});
