/**
 * A lecture note, read as two things: what the student wrote and what was
 * said (plan §4 item 4). Pure — the model call is `lib/ai/lectureReview.ts`,
 * the writes are `commands/reviewCommands.ts`.
 *
 * Positions only ever travel to the model and back. Anything kept longer is a
 * `UnitLocator`, found again in the note as it is when the review is written:
 * the student may have typed for ten minutes in between.
 */
import en from '@/locales/en/common.json';
import fr from '@/locales/fr/common.json';
import { parseAudioAnchor, type AudioAnchor } from '@/lib/recording/anchors';
import { parseSlideAnchor, type SlideAnchor } from '@/lib/slides/anchors';
import type { DocNode, NoteDoc } from '@/lib/schema';

export interface SaidParagraph {
  startMs: number;
  text: string;
}

/** One text block the student wrote. */
export interface NoteUnit {
  text: string;
  /** Its place among the note's units. */
  index: number;
  /** The top-level block it sits in: where something after it would go. */
  topIndex: number;
  anchor: AudioAnchor | null;
  /** The slide that was beside the note when it was started. */
  slide: SlideAnchor | null;
}

/** Enough of a unit to find it again after the note has changed. */
export interface UnitLocator {
  index: number;
  text: string;
  anchor: AudioAnchor | null;
}

interface TranscriptSection {
  recordingId: string;
  /** Top-level range, heading included, end exclusive. */
  start: number;
  end: number;
}

// Both languages, whatever the app is in now: the note may have been
// transcribed before the student switched.
const HEADINGS = new Set([en.transcription.heading, fr.transcription.heading]);
const PROVENANCE_OF = [en.transcription.provenanceOf, fr.transcription.provenanceOf];
export const reviewHeadings = [...HEADINGS];
export const reviewPrefixes = PROVENANCE_OF;

export function inlineText(node: DocNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return ' ';
  if (node.type === 'wikiLink')
    return String(node.attrs?.label ?? node.attrs?.title ?? '');
  if (typeof node.attrs?.latex === 'string') return node.attrs.latex;
  return (node.content ?? []).map(inlineText).join('');
}

function anchorOf(node: DocNode): AudioAnchor | null {
  return parseAudioAnchor(node.attrs?.audioAnchor);
}

function headingLevel(node: DocNode): number | null {
  return node.type === 'heading' ? Number(node.attrs?.level ?? 1) : null;
}

/**
 * The transcripts appended to this note. A heading alone is not proof — a
 * student may write one — so the line under it must be the provenance line
 * the transcriber wrote: never anchored, and opening with a duration.
 */
export function transcriptSections(doc: NoteDoc): TranscriptSection[] {
  const sections: TranscriptSection[] = [];
  doc.content.forEach((node, start) => {
    if (headingLevel(node) !== 2 || !HEADINGS.has(inlineText(node).trim())) return;
    const line = doc.content[start + 1];
    if (line?.type !== 'paragraph' || anchorOf(line)) return;
    if (!/^\d+:\d{2}(:\d{2})? /.test(`${inlineText(line)} `)) return;
    let recordingId: string | null = null;
    let end = start + 2;
    for (let index = start + 2; index < doc.content.length; index += 1) {
      const block = doc.content[index]!;
      const level = headingLevel(block);
      if (level !== null && level <= 2) break;
      const anchor = block.type === 'paragraph' ? anchorOf(block) : null;
      if (!anchor || (recordingId && anchor.recordingId !== recordingId)) continue;
      recordingId = anchor.recordingId;
      // What follows the last spoken paragraph is the student's again.
      end = index + 1;
    }
    if (recordingId) sections.push({ recordingId, start, end });
  });
  return sections;
}

/** A transcript in a note of its own, rather than one appended to a lecture. */
export function isTranscriptNote(doc: NoteDoc): boolean {
  const first = doc.content[0];
  if (first?.type !== 'paragraph') return false;
  const text = inlineText(first);
  return (
    PROVENANCE_OF.some((prefix) => text.startsWith(`${prefix} `)) &&
    Boolean(first.content?.some((node) => node.type === 'wikiLink'))
  );
}

function paragraphsIn(nodes: DocNode[], recordingId: string): SaidParagraph[] {
  return nodes
    .flatMap((node) => {
      const anchor = node.type === 'paragraph' ? anchorOf(node) : null;
      const text = inlineText(node).trim();
      return anchor?.recordingId === recordingId && text
        ? [{ startMs: anchor.offsetMs, text }]
        : [];
    })
    .sort((left, right) => left.startMs - right.startMs);
}

/** What was said, from the section appended to the lecture note itself. */
export function appendedTranscript(doc: NoteDoc, recordingId: string): SaidParagraph[] {
  const section = transcriptSections(doc)
    .filter((candidate) => candidate.recordingId === recordingId)
    .pop();
  return section
    ? paragraphsIn(doc.content.slice(section.start, section.end), recordingId)
    : [];
}

/** What was said, from a transcript note, whose own audio is `attachmentId`. */
export function transcriptNoteParagraphs(
  doc: NoteDoc,
  attachmentId: string,
): SaidParagraph[] {
  return paragraphsIn(doc.content, attachmentId);
}

const TEXT_BLOCKS = new Set(['paragraph', 'heading', 'codeBlock', 'mathBlock']);

export function noteUnits(doc: NoteDoc): NoteUnit[] {
  const sections = transcriptSections(doc);
  const units: NoteUnit[] = [];
  const visit = (node: DocNode, topIndex: number) => {
    if (TEXT_BLOCKS.has(node.type)) {
      const text = inlineText(node).replace(/\s+/g, ' ').trim();
      if (text)
        units.push({
          text,
          index: units.length,
          topIndex,
          anchor: anchorOf(node),
          slide: parseSlideAnchor(node.attrs?.slideAnchor),
        });
      return;
    }
    for (const child of node.content ?? []) visit(child, topIndex);
  };
  doc.content.forEach((node, topIndex) => {
    if (sections.some(({ start, end }) => topIndex >= start && topIndex < end)) return;
    visit(node, topIndex);
  });
  return units;
}

export function locatorFor(unit: NoteUnit): UnitLocator {
  return { index: unit.index, text: unit.text, anchor: unit.anchor };
}

/**
 * The unit a locator named, in the note as it is now: the block with the same
 * anchor (its typo may have been fixed since), else the nearest one that still
 * says the same thing. `null` when neither exists — the caller skips it.
 */
export function findUnit(units: NoteUnit[], locator: UnitLocator): NoteUnit | null {
  const nearest = (candidates: NoteUnit[]) =>
    candidates.sort(
      (left, right) =>
        Math.abs(left.index - locator.index) - Math.abs(right.index - locator.index),
    )[0] ?? null;
  const anchor = locator.anchor;
  if (anchor) {
    const anchored = nearest(
      units.filter(
        (unit) =>
          unit.anchor?.recordingId === anchor.recordingId &&
          unit.anchor.offsetMs === anchor.offsetMs,
      ),
    );
    if (anchored) return anchored;
  }
  return nearest(units.filter((unit) => unit.text === locator.text));
}

export interface MissedPoint {
  id: string;
  /** `null` for a note with nothing in it yet. */
  after: UnitLocator | null;
  recordingId: string;
  offsetMs: number;
  text: string;
}

/** Folded text with, for each of its characters, where it came from. */
function foldWithMap(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!.replace(/[’‘`]/, "'").toLowerCase();
    const space = /\s/.test(char);
    if (space && (!folded || folded.endsWith(' '))) continue;
    for (const piece of space ? ' ' : char) {
      folded += piece;
      map.push(index);
    }
  }
  return { folded, map };
}

/** Where `quote` is in `text`, forgiving case, spacing and curly quotes. */
export function findQuote(
  text: string,
  quote: string,
): { start: number; end: number } | null {
  const wanted = foldWithMap(
    quote.replace(/^["«»“”\s.…]+|["«»“”\s.…]+$/g, ''),
  ).folded.trim();
  if (wanted.length < 3) return null;
  const { folded, map } = foldWithMap(text);
  const at = folded.indexOf(wanted);
  if (at < 0) return null;
  return { start: map[at]!, end: map[at + wanted.length - 1]! + 1 };
}
