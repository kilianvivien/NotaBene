import type { Ipc, Progress } from '../ipc.generated';
import { invoke } from '../ipc';
import { listen } from '@tauri-apps/api/event';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { decodeBase64 } from '@/lib/archive/base64';
import { RecordingUsageSchema } from '@/lib/schema';
import type {
  BackupFile,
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
async function runJob<K extends 'backups_write' | 'backups_inspect' | 'backups_restore'>(
  command: K,
  args: Ipc[K]['args'],
  job: BackupJob | undefined,
): Promise<Ipc[K]['result']> {
  if (!job?.onProgress && !job?.signal) return invoke(command, args);
  job.signal?.throwIfAborted();
  const jobId = crypto.randomUUID();
  const unlisten = job.onProgress
    ? await listen<BackupProgress & Progress>(PROGRESS_EVENT, (event) => {
        const { jobId: id, phase, done, total } = event.payload;
        if (id === jobId) job.onProgress?.({ phase, done, total });
      })
    : null;
  const abort = () => void invoke('backups_cancel', { jobId }).catch(() => undefined);
  job.signal?.addEventListener('abort', abort, { once: true });
  try {
    job.signal?.throwIfAborted();
    return await invoke(command, { ...args, jobId });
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
  summary: () => invoke('storage_summary'),
  accessStatus: () => invoke('library_access_status'),
  relocateLibrary: (destination: string) => invoke('library_relocate', { destination }),
  integrityCheck: () => invoke('db_integrity_check'),
  backupsDir: () => invoke('backups_dir'),
  exportsDir: () => invoke('exports_dir'),
  listBackups: (folder?: string) => invoke('backups_list', { folder }),
  readBackup: async (path: string) =>
    new Blob([await decodeBase64(await invoke('backups_read', { path }))], {
      type: 'application/x-notabene-backup',
    }),
  writeBackup: (destination, job) => runJob('backups_write', { destination }, job),
  inspectBackup: (path, job) => runJob('backups_inspect', { path }, job),
  restoreBackup: (path, fingerprint, library, mode, job) =>
    runJob('backups_restore', { path, fingerprint, library, mode }, job),
  pruneBackups: (keep: number) => invoke('backups_prune', { keep }),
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
