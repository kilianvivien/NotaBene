/**
 * What the student refused, so that it is not proposed again.
 *
 * The same shape as `vocabulary/learned.ts`: a per-device preference in the
 * webview's own storage, never library data, a backup or an export. It holds
 * ids and folded words, no note text, and nothing here is sent to a provider:
 * the lists are filtered after they are made.
 *
 * Each entry stops one suggestion. Ignoring a link says nothing about whether
 * the two notes are related, and an agent's tools do not read this at all:
 * what an agent is asked to look for is a new question.
 */
import { z } from 'zod';
import { foldKey, wordsIn } from '@/lib/vocabulary/text';

const STORAGE_KEY = 'notabene.refusals.v1';
/** Per kind. Past this the oldest are forgotten first. */
const MAX_PER_KIND = 500;
/** One Escape can mean "not now". The third for the same word means "no". */
export const COMPLETION_REFUSALS = 3;
/** The same word fixed this often is a word the course should know. */
export const FIXES_BEFORE_OFFER = 3;

const Id = z.string().min(1).max(200);
const Key = z.string().min(1).max(200);

const PairSchema = z.object({ a: Id, b: Id });
const ReviewSchema = z.object({
  noteId: Id,
  recordingId: Id,
  point: z.enum(['missed', 'stressed', 'task']),
  offsetMs: z.number().nonnegative(),
  words: z.array(Key).max(24),
});
/** `scope` is a course id, or `library` for a note without one. */
const SpellingSchema = z.object({ scope: Id, heard: Key, term: Key });
const FixSchema = z.object({
  scope: Id,
  heard: Key,
  term: Key,
  count: z.number().int().positive(),
  declined: z.boolean(),
});
const CompletionSchema = z.object({
  scope: Id,
  key: Key,
  count: z.number().int().positive(),
});

const SCHEMAS = {
  /** A link suggestion that was ignored. */
  link: PairSchema,
  /** A related note marked *Not related*. */
  related: PairSchema,
  /** A review point that was skipped. */
  review: ReviewSchema,
  /** A respelling the student changed back. */
  spelling: SpellingSchema,
  /** A misheard word the student fixed, and whether they declined the term. */
  fix: FixSchema,
  /** A completion dismissed with Escape. */
  completion: CompletionSchema,
  /** What the vocabulary respelled. Not a refusal: it is how one is noticed. */
  respelled: SpellingSchema,
};

type Kind = keyof typeof SCHEMAS;
type Entry<K extends Kind> = z.infer<(typeof SCHEMAS)[K]>;
type Memory = { [K in Kind]: Record<string, Entry<K>> };

export type ReviewPoint = Entry<'review'>;
export type RefusalKind = Exclude<Kind, 'respelled'>;
export const REFUSAL_KINDS: readonly RefusalKind[] = [
  'link',
  'related',
  'review',
  'spelling',
  'fix',
  'completion',
];

const empty = (): Memory => ({
  link: {},
  related: {},
  review: {},
  spelling: {},
  fix: {},
  completion: {},
  respelled: {},
});

let cache: Memory | null = null;

function load(): Memory {
  if (cache) return cache;
  const memory = empty();
  cache = memory;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (typeof parsed === 'object' && parsed !== null) {
      for (const kind of Object.keys(SCHEMAS) as Kind[]) {
        const entries = (parsed as Record<string, unknown>)[kind];
        if (typeof entries !== 'object' || entries === null) continue;
        for (const [id, value] of Object.entries(entries)) {
          const entry = SCHEMAS[kind].safeParse(value);
          // One damaged entry costs that entry, not the rest.
          if (entry.success) (memory[kind] as Record<string, unknown>)[id] = entry.data;
        }
      }
    }
  } catch {
    // Unavailable or hand-edited storage: start from nothing.
  }
  return memory;
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(load()));
  } catch {
    // A full store means a suggestion may come back, never an error.
  }
}

function put<K extends Kind>(kind: K, id: string, entry: Entry<K>): void {
  const entries = load()[kind] as Record<string, Entry<K>>;
  // Written again at the end, so the oldest is what the limit drops.
  delete entries[id];
  entries[id] = entry;
  const ids = Object.keys(entries);
  for (const stale of ids.slice(0, Math.max(0, ids.length - MAX_PER_KIND))) {
    delete entries[stale];
  }
  persist();
}

function drop(kind: Kind, id: string): void {
  if (!(id in load()[kind])) return;
  delete load()[kind][id];
  persist();
}

// -- pairs of notes -----------------------------------------------------------

/** Neither kind has a direction: a pair refused one way is refused. */
const pairId = (a: string, b: string) => [a, b].sort().join('>');

export function refusePair(kind: 'link' | 'related', a: string, b: string): void {
  put(kind, pairId(a, b), { a, b });
}

export function isPairRefused(kind: 'link' | 'related', a: string, b: string): boolean {
  return pairId(a, b) in load()[kind];
}

/** The notes the student said are not related to this one. */
export function notRelatedTo(noteId: string): Set<string> {
  return new Set(
    Object.values(load().related).flatMap(({ a, b }) =>
      a === noteId ? [b] : b === noteId ? [a] : [],
    ),
  );
}

// -- review points ------------------------------------------------------------

/** A second transcription can cut its paragraphs a little differently. */
const SAME_MOMENT_MS = 30_000;
/** A model words the same point anew each time. */
const SAME_WORDS = 0.4;

const reviewId = (point: ReviewPoint) =>
  `${point.recordingId}:${point.point}:${point.offsetMs}:${point.words.join(' ')}`;

/** The telling words of a point, folded and sorted: enough to know it again. */
export function pointWords(text: string): string[] {
  const words = wordsIn(text)
    .map(foldKey)
    .filter((word) => word.length >= 4);
  return [...new Set(words)].sort().slice(0, 24);
}

export function refuseReviewPoint(point: ReviewPoint): void {
  put('review', reviewId(point), point);
}

export function allowReviewPoint(point: ReviewPoint): void {
  drop('review', reviewId(point));
}

/** What was skipped for one recording, as it stands now. */
export function skippedReviewPoints(recordingId: string): ReviewPoint[] {
  return Object.values(load().review).filter(
    (point) => point.recordingId === recordingId,
  );
}

/**
 * The same kind of point, from the same moment, in much the same words. The
 * moment alone would silence a second point made in the same breath.
 */
export function isSamePoint(left: ReviewPoint, right: ReviewPoint): boolean {
  if (left.recordingId !== right.recordingId || left.point !== right.point) return false;
  if (Math.abs(left.offsetMs - right.offsetMs) > SAME_MOMENT_MS) return false;
  const fewest = Math.min(left.words.length, right.words.length);
  if (!fewest) return left.offsetMs === right.offsetMs;
  const shared = left.words.filter((word) => right.words.includes(word)).length;
  return shared / fewest >= SAME_WORDS;
}

// -- transcript words ---------------------------------------------------------

const spellingId = (scope: string, heard: string, term: string) =>
  `${scope}:${heard}>${term}`;

/** Remember what the vocabulary changed, to notice it being changed back. */
export function recordRespelled(
  scope: string,
  changes: readonly { heard: string; term: string }[],
): void {
  for (const { heard, term } of changes) {
    put('respelled', spellingId(scope, heard, term), { scope, heard, term });
  }
}

export function wasRespelled(scope: string, heard: string, term: string): boolean {
  return spellingId(scope, heard, term) in load().respelled;
}

export function refuseSpelling(scope: string, heard: string, term: string): void {
  put('spelling', spellingId(scope, heard, term), { scope, heard, term });
}

export function isSpellingRefused(scope: string, heard: string, term: string): boolean {
  return spellingId(scope, heard, term) in load().spelling;
}

/** The student wrote the term themself after all: the later decision counts. */
export function allowSpelling(scope: string, heard: string, term: string): void {
  drop('spelling', spellingId(scope, heard, term));
}

/** Count one fix. Answers true when the term is worth offering. */
export function recordFix(scope: string, heard: string, term: string): boolean {
  const back = load().fix[spellingId(scope, term, heard)];
  if (back && !back.declined) {
    // The student went back on an earlier fix: that one no longer counts.
    if (back.count > 1) {
      put('fix', spellingId(scope, term, heard), { ...back, count: back.count - 1 });
    } else drop('fix', spellingId(scope, term, heard));
    return false;
  }
  const id = spellingId(scope, heard, term);
  const known = load().fix[id];
  const count = (known?.count ?? 0) + 1;
  const declined = known?.declined ?? false;
  put('fix', id, { scope, heard, term, count, declined });
  return !declined && count >= FIXES_BEFORE_OFFER;
}

export function declineTerm(scope: string, heard: string, term: string): void {
  const id = spellingId(scope, heard, term);
  const count = load().fix[id]?.count ?? FIXES_BEFORE_OFFER;
  put('fix', id, { scope, heard, term, count, declined: true });
}

/** The term is in the course now: nothing left to count. */
export function settleFix(scope: string, heard: string, term: string): void {
  drop('fix', spellingId(scope, heard, term));
}

// -- word completion ----------------------------------------------------------

const completionId = (scope: string, key: string) => `${scope}:${key}`;

export function refuseCompletion(scope: string, key: string): void {
  const count = (load().completion[completionId(scope, key)]?.count ?? 0) + 1;
  put('completion', completionId(scope, key), { scope, key, count });
}

/** Taken with Tab, or added to the course: the second decision counts. */
export function allowCompletion(scope: string, key: string): void {
  drop('completion', completionId(scope, key));
}

export function isCompletionRefused(scope: string, key: string): boolean {
  const entry = load().completion[completionId(scope, key)];
  return (entry?.count ?? 0) >= COMPLETION_REFUSALS;
}

export function forgetRefusedCompletions(): void {
  load().completion = {};
  persist();
}

// -- Settings -----------------------------------------------------------------

export type Refusal = {
  [K in RefusalKind]: { kind: K; id: string; entry: Entry<K> };
}[RefusalKind];

/**
 * Everything that stops a suggestion now, newest first. A count still under
 * its threshold stops nothing, so it is not in the list.
 */
export function listRefusals(): Refusal[] {
  const memory = load();
  return REFUSAL_KINDS.flatMap((kind) =>
    Object.entries(memory[kind])
      .reverse()
      .map(([id, entry]) => ({ kind, id, entry }) as Refusal),
  ).filter((refusal) =>
    refusal.kind === 'fix'
      ? refusal.entry.declined
      : refusal.kind !== 'completion' || refusal.entry.count >= COMPLETION_REFUSALS,
  );
}

export function forgetRefusal({ kind, id }: Pick<Refusal, 'kind' | 'id'>): void {
  drop(kind, id);
}

/** Everything, the counts and the noted respellings included. */
export function forgetAllRefusals(): void {
  cache = empty();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was kept where nothing can be removed.
  }
}

/** Tests only: read the storage again, as a relaunch does. */
export function reloadRefusals(): void {
  cache = null;
}
