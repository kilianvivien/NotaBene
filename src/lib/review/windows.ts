/**
 * Cutting a lecture into calls a small model can read (plan §4 item 4).
 *
 * The student's own anchors say where one thought ended and the next began,
 * so a window is cut at one of them when it can be. Each window carries the
 * blocks written around that stretch; a note typed without a recording has no
 * such clock, and every window is compared with all of it.
 */
import { slideKey } from '@/lib/slides/anchors';
import type { NoteUnit, SaidParagraph } from './lecture';

export interface SaidPiece {
  startMs: number;
  /** The whole transcript paragraph this came from. */
  paragraph: SaidParagraph;
  text: string;
}

export interface ReviewWindow {
  units: { unit: NoteUnit; text: string }[];
  said: SaidPiece[];
  /** What was on the slides these blocks were typed against. */
  slides: string[];
}

export interface WindowBudget {
  /** Characters of transcript in one window. */
  saidChars: number;
  /** Characters of the student's blocks in one window. */
  noteChars: number;
  /** Characters of slide text in one window, when the note has any. */
  slideChars: number;
}

/** A slide's text by its anchor's key (`slideKey`). */
export type SlideTexts = ReadonlyMap<string, string>;

/** Positions, times and separators cost something too. */
const LINE_OVERHEAD = 16;
/** A block is shown to be recognised, not to be read in full. */
const UNIT_CHARS = 400;
const MIN_UNIT_CHARS = 60;
/** Enough for the words on a slide; a page of prose is not a slide. */
const SLIDE_CHARS = 600;

/** A paragraph longer than a window — a transcript the student joined up by
 * hand — is cut at a space rather than clipped: nothing said is dropped. */
function pieces(said: SaidParagraph[], limit: number): SaidPiece[] {
  return said.flatMap((paragraph) => {
    const out: SaidPiece[] = [];
    let rest = paragraph.text;
    while (rest.length > limit) {
      const space = rest.lastIndexOf(' ', limit);
      const cut = space > limit / 2 ? space : limit;
      out.push({
        startMs: paragraph.startMs,
        paragraph,
        text: rest.slice(0, cut).trim(),
      });
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push({ startMs: paragraph.startMs, paragraph, text: rest });
    return out;
  });
}

/** When each block was written: its own anchor, else the one before it. */
function unitTimes(units: NoteUnit[], recordingId: string): number[] | null {
  const own = units.map((unit) =>
    unit.anchor?.recordingId === recordingId ? unit.anchor.offsetMs : null,
  );
  const first = own.find((time) => time !== null);
  if (first === undefined || first === null) return null;
  let last = first;
  return own.map((time) => (last = time ?? last));
}

/** As many blocks as fit, whole if possible, shortened if not. Past that, the
 * ones nearest in time are kept — and evenly spread ones when there is no
 * clock to be near to. */
function fitUnits(
  units: NoteUnit[],
  limit: number,
  distance: ((unit: NoteUnit) => number) | null,
): ReviewWindow['units'] {
  if (!units.length) return [];
  const room = Math.max(1, Math.floor(limit / (MIN_UNIT_CHARS + LINE_OVERHEAD)));
  let kept = units;
  if (units.length > room) {
    kept = distance
      ? [...units]
          .sort((left, right) => distance(left) - distance(right))
          .slice(0, room)
          .sort((left, right) => left.index - right.index)
      : Array.from(
          { length: room },
          (_, index) => units[Math.floor((index * units.length) / room)]!,
        );
  }
  // The short blocks leave room the long ones can use.
  let clip = UNIT_CHARS;
  const cost = () =>
    kept.reduce(
      (total, unit) => total + Math.min(unit.text.length, clip) + LINE_OVERHEAD,
      0,
    );
  while (clip > MIN_UNIT_CHARS && cost() > limit) clip -= 20;
  return kept.map((unit) => ({
    unit,
    text: unit.text.length > clip ? `${unit.text.slice(0, clip - 1)}…` : unit.text,
  }));
}

/** The slides a window's blocks name, in order, each cut to an even share. */
function fitSlides(
  units: ReviewWindow['units'],
  texts: SlideTexts,
  limit: number,
): string[] {
  const keys = new Set(
    units.flatMap(({ unit }) => (unit.slide ? [slideKey(unit.slide)] : [])),
  );
  const found = [...keys].flatMap((key) => texts.get(key) ?? []);
  const share = Math.min(
    SLIDE_CHARS,
    Math.floor(limit / Math.max(1, found.length)) - LINE_OVERHEAD,
  );
  // Too many for any of them to say something: better none than shreds.
  if (share < MIN_UNIT_CHARS) return [];
  return found.map((text) =>
    text.length > share ? `${text.slice(0, share - 1)}…` : text,
  );
}

export function reviewWindows(
  units: NoteUnit[],
  said: SaidParagraph[],
  recordingId: string,
  budget: WindowBudget,
  slides: SlideTexts = new Map(),
): ReviewWindow[] {
  const all = pieces(said, Math.max(200, budget.saidChars - LINE_OVERHEAD));
  const times = unitTimes(units, recordingId);
  const boundaries = [...new Set(times ?? [])].sort((a, b) => a - b);
  const startsBlock = (index: number) =>
    boundaries.some(
      (time) => time <= all[index]!.startMs && time > all[index - 1]!.startMs,
    );

  const windows: ReviewWindow[] = [];
  let start = 0;
  while (start < all.length) {
    let end = start;
    let size = 0;
    while (end < all.length) {
      const next = all[end]!.text.length + LINE_OVERHEAD;
      if (end > start && size + next > budget.saidChars) break;
      size += next;
      end += 1;
    }
    // Back up to where the student started a new block, unless that would
    // leave the window half empty.
    if (end < all.length) {
      for (let cut = end; cut > start + (end - start) / 2; cut -= 1) {
        if (!startsBlock(cut)) continue;
        end = cut;
        break;
      }
    }
    const slice = all.slice(start, end);
    const from = slice[0]!.startMs;
    const to = all[end]?.startMs ?? Number.POSITIVE_INFINITY;
    let around = units;
    if (times) {
      // One block either side: a point is often written a sentence after it
      // was made, which puts it on the far side of the cut.
      const before = boundaries.filter((time) => time <= from).slice(-2)[0] ?? 0;
      const after = boundaries.find((time) => time >= to) ?? Number.POSITIVE_INFINITY;
      around = units.filter(
        (_, index) => times[index]! >= before && times[index]! <= after,
      );
    }
    const middle = slice[Math.floor(slice.length / 2)]!.startMs;
    const shown = fitUnits(
      around,
      budget.noteChars,
      times ? (unit) => Math.abs((times[unit.index] ?? 0) - middle) : null,
    );
    windows.push({
      units: shown,
      said: slice,
      slides: fitSlides(shown, slides, budget.slideChars),
    });
    start = end;
  }
  return windows;
}
