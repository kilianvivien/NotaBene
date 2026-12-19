import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assets, library, storage } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import type { Asset, Attachment, RecordingUsage } from '@/lib/schema';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { createNoteCommand } from './noteCommands';
import { compactRecordingsCommand } from './recordingStorageCommands';

const OLD = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const NEW = 'c'.repeat(64);

function asset(id: string, bytes: number): Asset {
  return {
    id,
    mime: 'audio/mp4',
    bytes,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function attachment(id: string, noteId: string, assetId: string): Attachment {
  return {
    id,
    noteId,
    assetId,
    name: `${id}.m4a`,
    createdAt: '2026-01-01T00:00:00.000Z',
    annotations: [],
    url: null,
    fetchedAt: null,
    importedAnnotationKeys: [],
  };
}

let rows: RecordingUsage[];
let lecture: string;
let transcript: string;

beforeEach(async () => {
  memoryLibraryAdapter.reset();
  const a = await createNoteCommand({ title: 'Lecture' });
  const b = await createNoteCommand({ title: 'Transcript' });
  if (!a.ok || !b.ok) throw new Error('setup');
  lecture = a.value.id;
  transcript = b.value.id;
  // The transcript note anchors to a copy of the lecture's recording that
  // shares its asset: compacting one must move both.
  await memoryLibraryAdapter.upsertAttachment(attachment('rec', lecture, OLD));
  await memoryLibraryAdapter.upsertAttachment(attachment('copy', transcript, OLD));
  await memoryLibraryAdapter.upsertAttachment(attachment('other', lecture, OTHER));
  rows = [
    {
      attachmentId: 'rec',
      noteId: lecture,
      courseId: 'physics',
      assetId: OLD,
      mime: 'audio/mp4',
      bytes: 1000,
    },
    {
      attachmentId: 'copy',
      noteId: transcript,
      courseId: null,
      assetId: OLD,
      mime: 'audio/mp4',
      bytes: 1000,
    },
    {
      attachmentId: 'other',
      noteId: lecture,
      courseId: 'physics',
      assetId: OTHER,
      mime: 'audio/mp4',
      bytes: 500,
    },
  ];
  storage.listRecordings = vi.fn(async () => rows);
  library.replaceRecordingAsset = vi.fn(async () => undefined);
  vi.spyOn(assets, 'collectGarbage').mockResolvedValue({ removed: 1, bytes: 1000 });
});

afterEach(() => {
  delete storage.listRecordings;
  delete assets.compactAudio;
  delete library.replaceRecordingAsset;
  useRecordingStore.setState({ status: 'idle' });
  vi.restoreAllMocks();
});

describe('compacting recordings', () => {
  it('repoints every attachment on a compacted asset, then collects the original', async () => {
    assets.compactAudio = vi.fn(async (id: string) =>
      id === OLD
        ? { outcome: 'compacted' as const, asset: asset(NEW, 400), beforeBytes: 1000 }
        : { outcome: 'alreadyCompact' as const },
    );

    const result = await compactRecordingsCommand({
      kind: 'course',
      courseId: 'physics',
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        compacted: 1,
        alreadyCompact: 1,
        failed: 0,
        bytesBefore: 1000,
        bytesAfter: 400,
      },
    });
    expect(library.replaceRecordingAsset).toHaveBeenCalledExactlyOnceWith(OLD, NEW);
    expect(assets.collectGarbage).toHaveBeenCalledOnce();
  });

  it('keeps the original when replacing its references fails', async () => {
    assets.compactAudio = vi.fn(async () => ({
      outcome: 'compacted' as const,
      asset: asset(NEW, 400),
      beforeBytes: 1000,
    }));
    vi.mocked(library.replaceRecordingAsset!).mockRejectedValue(
      new Error('write failed'),
    );

    const result = await compactRecordingsCommand({
      kind: 'attachments',
      attachmentIds: ['rec'],
    });

    expect(result).toMatchObject({ ok: true, value: { compacted: 0, failed: 1 } });
    expect(assets.collectGarbage).not.toHaveBeenCalled();
  });

  it('leaves a recording that fails exactly as it was', async () => {
    assets.compactAudio = vi.fn(async () => {
      throw new Error('COMPACT_MISMATCH: 5400000 ms became 5300000 ms');
    });

    const result = await compactRecordingsCommand({
      kind: 'attachments',
      attachmentIds: ['rec'],
    });

    expect(result).toMatchObject({
      ok: true,
      value: { failed: 1, firstError: 'COMPACT_MISMATCH' },
    });
    expect(
      (await library.listAttachments(lecture)).find((e) => e.id === 'rec')?.assetId,
    ).toBe(OLD);
    expect(assets.collectGarbage).not.toHaveBeenCalled();
  });

  it('stops between recordings, never inside one', async () => {
    const controller = new AbortController();
    assets.compactAudio = vi.fn(async () => {
      controller.abort();
      return { outcome: 'compacted' as const, asset: asset(NEW, 400), beforeBytes: 1000 };
    });

    const result = await compactRecordingsCommand(
      { kind: 'all' },
      { signal: controller.signal },
    );

    expect(assets.compactAudio).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ ok: true, value: { compacted: 1 } });
  });

  it('waits while a recording is running', async () => {
    assets.compactAudio = vi.fn();
    useRecordingStore.setState({ status: 'recording' });
    const result = await compactRecordingsCommand({ kind: 'all' });
    expect(result).toMatchObject({ ok: false, code: 'conflict' });
    expect(assets.compactAudio).not.toHaveBeenCalled();
  });

  it('is a desktop feature', async () => {
    const result = await compactRecordingsCommand({ kind: 'all' });
    expect(result).toMatchObject({ ok: false, code: 'not_supported' });
  });
});
