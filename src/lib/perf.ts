/**
 * Named performance entries for the 1.7 year-library harness (plan §6 item 0).
 *
 * Every row of the budget table is a `notabene-*` measure, read from the
 * Tauri build's Web Inspector or a `PerformanceObserver`. They cost a
 * timestamp each, so they ship: a measurement that only exists in a special
 * build measures that build.
 */

/** Entries a student produces continuously (a keystroke, a seek). Cleared once
 * they pass this, so a day of typing does not grow the timeline without end. */
const MAX_ENTRIES_PER_NAME = 500;

export type PerfName =
  | 'notabene-native-launch'
  | 'notabene-restore-paint'
  | 'notabene-search-paint'
  | 'notabene-pdf-first-page'
  | 'notabene-mcp-write-paint'
  | 'notabene-note-open'
  | 'notabene-note-paint'
  | 'notabene-editor-autosave'
  | 'notabene-note-images'
  | 'notabene-recording-first-sound'
  | 'notabene-recording-seek'
  | 'notabene-graph-settled'
  | 'notabene-vocabulary-harvest'
  | 'notabene-keystroke-paint'
  | 'notabene-backup-write'
  | 'notabene-backup-restore'
  | 'notabene-source-import'
  | 'notabene-export'
  | 'notabene-core-load';

const counts = new Map<string, number>();

export function measureSince(
  name: PerfName,
  start: number,
  detail?: Record<string, unknown>,
): void {
  if (typeof performance?.measure !== 'function') return;
  const count = (counts.get(name) ?? 0) + 1;
  if (count > MAX_ENTRIES_PER_NAME) {
    performance.clearMeasures(name);
    counts.set(name, 1);
  } else {
    counts.set(name, count);
  }
  try {
    performance.measure(name, { start, end: performance.now(), detail });
  } catch {
    // A timeline that refuses an entry is no reason to fail the work measured.
  }
}

/** The part of a launch the webview cannot see: from the process starting to
 * this page's navigation. Added to `notabene-restore-paint`, which counts from
 * that navigation, it is the whole wait. `null` in a browser. */
export function measureNativeLaunch(processStartedAt: number | null): void {
  if (processStartedAt === null || typeof performance?.measure !== 'function') return;
  const duration = performance.timeOrigin - processStartedAt;
  // A reloaded page was not launched, and a clock set back says nothing.
  const [navigation] = performance.getEntriesByType(
    'navigation',
  ) as PerformanceNavigationTiming[];
  if (duration <= 0 || navigation?.type === 'reload') return;
  performance.measure('notabene-native-launch' satisfies PerfName, {
    start: 0,
    duration,
  });
}

/** Measure an async operation from now until it settles, success or not. */
export async function measured<T>(
  name: PerfName,
  work: () => Promise<T>,
  detail?: Record<string, unknown>,
): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    measureSince(name, start, detail);
  }
}

/** The next frame after this one has been painted: a keystroke's cost as the
 * student sees it, not as the transaction sees it. */
export function afterPaint(callback: () => void): void {
  if (typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => setTimeout(callback, 0));
}

// Keep timings out of IPC and persisted views. Identity distinguishes repeated
// searches for the same text and the list's background refreshes.
const searchStarts = new WeakMap<object, number>();
const searchResults = new WeakMap<object, object>();

export function startSearch(view: object): void {
  searchStarts.set(view, performance.now());
}

export function linkSearchResult(view: object, query: object): void {
  if (searchStarts.has(view)) searchResults.set(query, view);
}

export function watchSearchPaint(view: object, query: object): (() => void) | undefined {
  const started = searchStarts.get(view);
  if (started === undefined || searchResults.get(query) !== view) return;
  let active = true;
  afterPaint(() => {
    if (!active || !searchStarts.delete(view)) return;
    measureSince('notabene-search-paint', started);
  });
  return () => {
    active = false;
  };
}
