import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { decodeBase64 } from '@/lib/archive/base64';
import { RecordingUsageSchema } from '@/lib/schema';
import type {
  BackupFile,
  BackupInspection,
  BackupJob,
  BackupProgress,
  IntegrityReport,
  LibraryAccessStatus,
  StorageAdapter,
  StorageSummary,
} from './StorageAdapter';

/** Must match `src-tauri/src/backup.rs`. */
const PROGRESS_EVENT = 'backup-progress';
const CANCELLED = 'Backup cancelled';

/**
 * Run one native backup command as a job: its progress events are routed to
 * the caller, and an abort asks Rust to stop at its next read. Rust's own
 * refusal ("Backup cancelled") becomes an `AbortError`, which is what the
 * command layer reads as the student stopping it.
 */
async function runJob<T>(
  command: string,
  args: Record<string, unknown>,
  job: BackupJob | undefined,
): Promise<T> {
  if (!job?.onProgress && !job?.signal) return invoke<T>(command, args);
  job.signal?.throwIfAborted();
  const jobId = crypto.randomUUID();
  const unlisten = job.onProgress
    ? await listen<BackupProgress & { jobId: string }>(PROGRESS_EVENT, (event) => {
        const { jobId: id, phase, done, total } = event.payload;
        if (id === jobId) job.onProgress?.({ phase, done, total });
      })
    : null;
  const abort = () => void invoke('backups_cancel', { jobId }).catch(() => undefined);
  job.signal?.addEventListener('abort', abort, { once: true });
  try {
    job.signal?.throwIfAborted();
    return await invoke<T>(command, { ...args, jobId });
  } catch (error) {
    if (job.signal?.aborted || String(error).includes(CANCELLED)) {
      throw new DOMException(CANCELLED, 'AbortError');
    }
    throw error;
  } finally {
    job.signal?.removeEventListener('abort', abort);
    unlisten?.();
  }
}

export const tauriStorageAdapter: StorageAdapter = {
  summary: () => invoke<StorageSummary>('storage_summary'),
  accessStatus: () => invoke<LibraryAccessStatus>('library_access_status'),
  relocateLibrary: (destination: string) =>
    invoke<string>('library_relocate', { destination }),
  integrityCheck: () => invoke<IntegrityReport>('db_integrity_check'),
  backupsDir: () => invoke<string>('backups_dir'),
  exportsDir: () => invoke<string>('exports_dir'),
  listBackups: (folder?: string) => invoke<BackupFile[]>('backups_list', { folder }),
  readBackup: async (path: string) =>
    new Blob([await decodeBase64(await invoke<string>('backups_read', { path }))], {
      type: 'application/x-notabene-backup',
    }),
  writeBackup: (destination, job) =>
    runJob<string[]>('backups_write', { destination }, job),
  inspectBackup: (path, job) =>
    runJob<BackupInspection>('backups_inspect', { path }, job),
  restoreBackupAssets: (path, fingerprint, job) =>
    runJob<void>('backups_restore_assets', { path, fingerprint }, job),
  pruneBackups: (keep: number) => invoke<number>('backups_prune', { keep }),
  listRecordings: async () =>
    RecordingUsageSchema.array().parse(await invoke('library_list_recordings')),
  reveal: (path: string) => revealItemInDir(path),
};

/**
 * The browser build keeps its library in memory, so there is nothing on disk to
 * describe. `summary()` returns null rather than zeroes: a pane full of "0 B" is
 * a claim about storage, and the honest answer is that there is none.
 */
export const unavailableStorageAdapter: StorageAdapter = {
  async summary(): Promise<StorageSummary | null> {
    return null;
  },
  async accessStatus(): Promise<LibraryAccessStatus | null> {
    return null;
  },
  async relocateLibrary(): Promise<string> {
    throw new Error('moving the library requires the desktop app');
  },
  async integrityCheck(): Promise<IntegrityReport> {
    throw new Error('checking the database requires the desktop app');
  },
  async backupsDir(): Promise<string> {
    throw new Error('managed backups require the desktop app');
  },
  async exportsDir(): Promise<string> {
    throw new Error('managed exports require the desktop app');
  },
  async listBackups(): Promise<BackupFile[]> {
    return [];
  },
  async readBackup(): Promise<Blob | null> {
    return null;
  },
  async pruneBackups(): Promise<number> {
    return 0;
  },
  async reveal(): Promise<void> {
    throw new Error('revealing a file requires the desktop app');
  },
};
