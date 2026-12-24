/**
 * What the student refused, so that it is not offered again.
 *
 * Shaped like `vocabulary/learned.ts` and kept in the same place: this
 * webview's own storage, per device. It is not library data. It never enters a
 * backup or an export and is never sent to a provider, so refusals are applied
 * to what comes back from a model, not mentioned to it. It holds ids and folded
 * words in alphabetical order, never a sentence.
 *
 * Each refusal stops one suggestion and nothing more: a link waved away can
 * still be made by hand, and still be listed as a related note.
 */
import { z } from 'zod';
import { foldKey } from '@/lib/vocabulary';

const STORAGE_KEY = 'notabene.refusals.v1';
/** Per kind. Past this the oldest is forgotten first. */
const MAX_PER_KIND = 500;

/** Two notes, in either order. */
const Pair = { a: z.string(), b: z.string() };
const RefusalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('link'), ...Pair }),
  z.object({ kind: z.literal('related'), ...Pair }),
  z.object({
    kind: z.literal('review'),
    noteId: z.string(),
    recordingId: z.string(),
    proposal: z.enum(['missed', 'stressed', 'task']),
    offsetMs: z.number(),
    words: z.array(z.string()),
  }),
  /** A misheard word respelled as `term`, that the student spelled back. */
  z.object({ kind: z.literal('word'), heard: z.string(), term: z.string() }),
]);

export type Refusal = z.infer<typeof RefusalSchema>;
export type RefusalKind = Refusal['kind'];
export const REFUSAL_KINDS: readonly RefusalKind[] = [
  'link',
  'related',
  'review',
  'word',
];

let cache: Refusal[] | null = null;

function load(): Refusal[] {
  if (cache) return cache;
  cache = [];
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    // One entry a later version wrote, or a hand broke, costs only itself.
    if (Array.isArray(stored)) {
      cache = stored.flatMap((entry) => {
        const parsed = RefusalSchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      });
    }
  } catch {
    // Unavailable storage: suggestions simply come back.
  }
  return cache;
}

function save(next: Refusal[]): void {
  cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Remembered until the app quits, then offered again.
  }
}

export function refusalKey(refusal: Refusal): string {
  switch (refusal.kind) {
    case 'link':
    case 'related':
      return `${refusal.kind}:${[refusal.a, refusal.b].sort().join('>')}`;
    case 'review':
      return `review:${refusal.recordingId}:${refusal.proposal}:${refusal.offsetMs}:${refusal.words.join(' ')}`;
    case 'word':
      return `word:${refusal.heard}>${refusal.term}`;
  }
}

export function listRefusals(): readonly Refusal[] {
  return load();
}

export function refuse(refusal: Refusal): void {
  const key = refusalKey(refusal);
  const others = load().filter((entry) => refusalKey(entry) !== key);
  const same = others.filter((entry) => entry.kind === refusal.kind);
  const oldest = same.length >= MAX_PER_KIND ? same[0] : undefined;
  save([...others.filter((entry) => entry !== oldest), refusal]);
}

export function forgetRefusal(refusal: Refusal): void {
  const key = refusalKey(refusal);
  save(load().filter((entry) => refusalKey(entry) !== key));
}

export function forgetAllRefusals(): void {
  save([]);
}

export function pairRefused(kind: 'link' | 'related', a: string, b: string): boolean {
  const key = refusalKey({ kind, a, b });
  return load().some((entry) => entry.kind === kind && refusalKey(entry) === key);
}

export function respellingRefused(heard: string, term: string): boolean {
  return load().some(
    (entry) => entry.kind === 'word' && entry.heard === heard && entry.term === term,
  );
}

// -- Review points -----------------------------------------------------------

interface ReviewPoint {
  kind: 'missed' | 'stressed' | 'task';
  offsetMs: number;
  /** What the row says, in the model's words. */
  text: string;
}

const MAX_WORDS = 24;

function pointWords(text: string): string[] {
  const words = (text.match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(foldKey)
    .filter((word) => word.length >= 4);
  return [...new Set(words)].sort().slice(0, MAX_WORDS);
}

export function reviewRefusal(
  noteId: string,
  recordingId: string,
  point: ReviewPoint,
): Refusal {
  return {
    kind: 'review',
    noteId,
    recordingId,
    proposal: point.kind,
    offsetMs: point.offsetMs,
    words: pointWords(point.text),
  };
}

/** A second review words the same point its own way. It is the same one when it
 * comes from the same moment and shares most of its words; another point from
 * that moment has words of its own. */
const SAME_MOMENT_MS = 20_000;
const SAME_WORDS = 0.5;

export function reviewPointRefused(recordingId: string, point: ReviewPoint): boolean {
  const words = new Set(pointWords(point.text));
  return load().some((entry) => {
    if (
      entry.kind !== 'review' ||
      entry.recordingId !== recordingId ||
      entry.proposal !== point.kind ||
      Math.abs(entry.offsetMs - point.offsetMs) > SAME_MOMENT_MS
    )
      return false;
    const shared = entry.words.filter((word) => words.has(word)).length;
    const least = Math.min(entry.words.length, words.size);
    return least > 0 && shared / least >= SAME_WORDS;
  });
}

/** Tests start from storage, as the next launch would. */
export function resetRefusalsForTest(): void {
  cache = null;
}
