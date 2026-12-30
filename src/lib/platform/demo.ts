/**
 * The hosted web demo: the browser build on its in-memory library, with what
 * cannot work in a page left out. Nothing a visitor writes may outlive the
 * visit, so there is no durable storage here and none may be added.
 *
 * Imported first by `main.tsx`: the stores read `localStorage` as they load,
 * and by then an earlier visit must already be gone.
 */
import type { AppCommandId } from '@/lib/commands/appCommands';
import { isTauri } from './runtime';

export const isDemo: boolean = __DEMO__ && !isTauri;

export const DOWNLOAD_URL = 'https://github.com/kilianvivien/NotaBene/releases/latest';

/** Commands that need the desktop shell, or an AI provider. */
const HIDDEN: ReadonlySet<AppCommandId> = new Set<AppCommandId>([
  'app.checkUpdates',
  'backup.create',
  'backup.restore',
  'insert.wikipedia',
  'note.readAloud',
  'recording.toggle',
  'recording.dictation',
  'recording.playPause',
  'recording.skipBack',
  'recording.skipForward',
  'recording.transcribe',
  'lecture.review',
]);

export function hiddenInDemo(id: AppCommandId): boolean {
  return isDemo && (id.startsWith('ai.') || HIDDEN.has(id));
}

/** Layout and learned words are kept in `localStorage`; the demo promises that
 * nothing is. */
function forgetVisit(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('notabene')) localStorage.removeItem(key);
    }
  } catch {
    // Storage is blocked, so there is nothing to forget.
  }
}

if (isDemo) {
  forgetVisit();
  window.addEventListener('pagehide', forgetVisit);
}
