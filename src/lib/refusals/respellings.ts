/**
 * Which respellings the student undid.
 *
 * A transcription respells a doubtful word from the course's vocabulary and
 * leaves it highlighted. When the student puts back what was heard, that is an
 * answer, but it is given in the editor days later and says nothing by itself.
 * So the respellings of recent transcripts are kept (folded words and times),
 * and checked against those notes when the next transcription is about to
 * respell something.
 */
import { z } from 'zod';
import { parseAudioAnchor } from '@/lib/recording/anchors';
import { inlineText } from '@/lib/review/lecture';
import type { Note } from '@/lib/schema';
import { compactKey, type Respelling } from '@/lib/transcript/vocabulary';
import { refuse } from './refusals';

const STORAGE_KEY = 'notabene.respellings.v1';
const MAX_TRANSCRIPTS = 20;
const MAX_WORDS = 100;

const LedgerSchema = z.array(
  z.object({
    noteId: z.string(),
    words: z.array(
      z.object({ startMs: z.number(), heard: z.string(), term: z.string() }),
    ),
  }),
);
type Ledger = z.infer<typeof LedgerSchema>;

function read(): Ledger {
  try {
    const parsed = LedgerSchema.safeParse(
      JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]'),
    );
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function write(ledger: Ledger): void {
  try {
    if (ledger.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(ledger));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing is learned from this transcript.
  }
}

export function rememberRespellings(noteId: string, words: Respelling[]): void {
  if (!words.length) return;
  write(
    [...read(), { noteId, words: words.slice(0, MAX_WORDS) }].slice(-MAX_TRANSCRIPTS),
  );
}

/** Read those transcripts as they are now and refuse what was put back. */
export async function settleRespellings(
  getNote: (id: string) => Promise<Note | null>,
): Promise<void> {
  for (const { noteId, words } of read()) {
    const note = await getNote(noteId).catch(() => null);
    if (!note) continue;
    const paragraphs = new Map<number, string>();
    for (const node of note.doc.content) {
      const anchor = parseAudioAnchor(node.attrs?.audioAnchor);
      if (anchor) paragraphs.set(anchor.offsetMs, compactKey(inlineText(node)));
    }
    for (const { startMs, heard, term } of words) {
      const text = paragraphs.get(startMs);
      if (text?.includes(heard) && !text.includes(term)) {
        refuse({ kind: 'word', heard, term });
      }
    }
  }
}

/** Forget one respelling or all of them, or the same old transcripts would
 * teach it again next time. */
export function forgetRespellings(only?: { heard: string; term: string }): void {
  if (!only) return write([]);
  write(
    read().map(({ noteId, words }) => ({
      noteId,
      words: words.filter((word) => word.heard !== only.heard || word.term !== only.term),
    })),
  );
}
