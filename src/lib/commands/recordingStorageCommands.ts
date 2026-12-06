/**
 * Recordings on disk, and compacting the ones already made (plan §6 item 7).
 *
 * Compaction is the one lossy thing NotaBene does to a student's file, so it
 * happens only on a click, per course or per recording. Each recording is
 * re-encoded and checked in Rust, which hands back a *new* asset; this file
 * then repoints every attachment that used the old one — a transcript note's
 * copy shares its lecture's asset, and the two are matched by that id — and
 * only then lets garbage collection remove the original. A recording that
 * fails is left exactly as it was.
 */
import i18n from '@/lib/i18n';
import { assets, library, storage } from '@/lib/adapters';
import type { RecordingUsage } from '@/lib/schema';
import { attachmentsChanged } from '@/lib/state/attachmentStore';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { useTranscriptionStore } from '@/lib/state/transcriptionStore';
import { collectAssetGarbageCommand } from './noteCommands';
import { fail, ok, type CommandResult } from './types';

export type CompactScope =
  | { kind: 'all' }
  /** `null` is the recordings on notes in no course. */
  | { kind: 'course'; courseId: string | null }
  | { kind: 'attachments'; attachmentIds: string[] };

export interface CompactReport {
  compacted: number;
  alreadyCompact: number;
  failed: number;
  bytesBefore: number;
  bytesAfter: number;
  /** The first failure's code (`COMPACT_*`), for the message. */
  firstError: string | null;
}

export interface CompactJob {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export function compactionAvailable(): boolean {
  return Boolean(assets.compactAudio && storage.listRecordings);
}

export async function listRecordingsCommand(): Promise<CommandResult<RecordingUsage[]>> {
  if (!storage.listRecordings)
    return fail('not_supported', i18n.t('storage.desktopOnly'));
  try {
    return ok(await storage.listRecordings());
  } catch (error) {
    return fail('storage_failed', String(error));
  }
}

function inScope(row: RecordingUsage, scope: CompactScope): boolean {
  if (scope.kind === 'all') return true;
  if (scope.kind === 'course') return row.courseId === scope.courseId;
  return scope.attachmentIds.includes(row.attachmentId);
}

function errorCode(error: unknown): string {
  return /COMPACT_[A-Z]+/.exec(String(error))?.[0] ?? 'COMPACT_FAILED';
}

export async function compactRecordingsCommand(
  scope: CompactScope,
  job: CompactJob = {},
): Promise<CommandResult<CompactReport>> {
  if (!assets.compactAudio || !storage.listRecordings) {
    return fail('not_supported', i18n.t('storage.desktopOnly'));
  }
  // A transcription reads the asset by id, and a recording in progress is
  // about to add one: neither should find its audio swapped underneath it.
  if (
    useRecordingStore.getState().status !== 'idle' ||
    useTranscriptionStore.getState().status === 'running'
  ) {
    return fail('conflict', i18n.t('recordingStorage.busy'));
  }

  let rows: RecordingUsage[];
  try {
    rows = await storage.listRecordings();
  } catch (error) {
    return fail('storage_failed', String(error));
  }
  const assetIds = [
    ...new Set(rows.filter((row) => inScope(row, scope)).map((row) => row.assetId)),
  ];
  const report: CompactReport = {
    compacted: 0,
    alreadyCompact: 0,
    failed: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    firstError: null,
  };
  const replaced = new Map<string, string>();

  job.onProgress?.(0, assetIds.length);
  for (const [position, assetId] of assetIds.entries()) {
    // Between recordings, never during one: each is whole or untouched.
    if (job.signal?.aborted) break;
    try {
      const outcome = await assets.compactAudio(assetId);
      if (outcome.outcome === 'alreadyCompact') {
        report.alreadyCompact += 1;
      } else {
        // Every attachment on the old asset, in scope or not: a transcript
        // copy left on the original would lose its lecture.
        const users = rows.filter((row) => row.assetId === assetId);
        for (const user of users) {
          const attachment = (await library.listAttachments(user.noteId)).find(
            (entry) => entry.id === user.attachmentId,
          );
          if (attachment && attachment.assetId === assetId) {
            await library.upsertAttachment({ ...attachment, assetId: outcome.asset.id });
          }
        }
        replaced.set(assetId, outcome.asset.id);
        report.compacted += 1;
        report.bytesBefore += outcome.beforeBytes;
        report.bytesAfter += outcome.asset.bytes;
      }
    } catch (error) {
      report.failed += 1;
      report.firstError ??= errorCode(error);
    }
    job.onProgress?.(position + 1, assetIds.length);
  }

  if (replaced.size > 0) {
    // The player may hold a URL for an asset that is about to be collected.
    const playback = useLecturePlaybackStore.getState();
    const loaded = playback.recordings.find((entry) => entry.id === playback.loadedId);
    if (loaded && replaced.has(loaded.assetId)) playback.reset();
    attachmentsChanged();
    await collectAssetGarbageCommand();
  }
  if (
    job.signal?.aborted &&
    report.compacted + report.alreadyCompact + report.failed === 0
  ) {
    return fail('cancelled', 'Compaction stopped');
  }
  return ok(report);
}
