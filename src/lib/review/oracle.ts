/** Pre-M2 document transformations for parity tests only. */
import type { DocNode, NoteDoc } from '@/lib/schema';
import { formatOffset, parseAudioAnchor } from '@/lib/recording/anchors';
import {
  noteUnits,
  findUnit,
  inlineText,
  transcriptSections,
  isTranscriptNote,
  findQuote,
  type MissedPoint,
} from './lecture';

const STRESSED = 'var(--nb-mark-stressed)';
const anchorOf = (node: DocNode) => parseAudioAnchor(node.attrs?.audioAnchor);

/**
 * A missed point as a block. Plain text nodes throughout: the words come from
 * a model that read whatever was said in the room, and a `[[…]]` among them
 * must not become a link. The anchor is on the paragraph because a callout has
 * no such attribute and would lose it on the next save.
 */
export function missedPointCallout(
  point: Pick<MissedPoint, 'recordingId' | 'offsetMs' | 'text'>,
  label: string,
): DocNode {
  return {
    type: 'callout',
    attrs: { kind: 'info' },
    content: [
      {
        type: 'paragraph',
        attrs: {
          audioAnchor: { recordingId: point.recordingId, offsetMs: point.offsetMs },
        },
        content: [
          {
            type: 'text',
            text: `${label} · ${formatOffset(point.offsetMs)}`,
            marks: [{ type: 'bold' }],
          },
          { type: 'text', text: ` — ${point.text}` },
        ],
      },
    ],
  };
}

/** Insert the points, in lecture order, each after the block it follows. The
 * student's own blocks come back untouched, in the same order. */
export function insertMissedPoints(
  doc: NoteDoc,
  points: MissedPoint[],
  label: string,
): { doc: NoteDoc; skipped: string[] } {
  const units = noteUnits(doc);
  const places = new Map<number, MissedPoint[]>();
  const skipped: string[] = [];
  for (const point of [...points].sort((a, b) => a.offsetMs - b.offsetMs)) {
    const unit = point.after ? findUnit(units, point.after) : null;
    if (point.after && !unit) {
      skipped.push(point.id);
      continue;
    }
    const place = unit ? unit.topIndex : -1;
    places.set(place, [...(places.get(place) ?? []), point]);
  }
  const inserted = (place: number) =>
    (places.get(place) ?? []).map((point) => missedPointCallout(point, label));
  return {
    doc: {
      ...doc,
      content: [
        ...inserted(-1),
        ...doc.content.flatMap((node, index) => [node, ...inserted(index)]),
      ],
    },
    skipped,
  };
}

/**
 * Mark a stressed sentence in the transcript. A doubtful word keeps its own
 * highlight: that one asks for a second listen, and this must not hide it.
 * `null` when the sentence is not there any more.
 */
export function highlightStressed(
  doc: NoteDoc,
  moment: { recordingId: string; startMs: number; quote: string },
): NoteDoc | null {
  const appended = transcriptSections(doc).filter(
    (section) => section.recordingId === moment.recordingId,
  );
  // In a lecture note the student's own blocks carry the same recording id.
  // Only a transcript is ever marked.
  if (!appended.length && !isTranscriptNote(doc)) return null;
  const inTranscript = (index: number) =>
    isTranscriptNote(doc) ||
    appended.some(({ start, end }) => index >= start && index < end);

  for (const [index, block] of doc.content.entries()) {
    const anchor = block.type === 'paragraph' ? anchorOf(block) : null;
    if (
      !inTranscript(index) ||
      anchor?.recordingId !== moment.recordingId ||
      anchor.offsetMs !== moment.startMs
    ) {
      continue;
    }
    const range = findQuote(inlineText(block), moment.quote);
    if (!range) continue;
    let cursor = 0;
    const content = (block.content ?? []).flatMap((node): DocNode[] => {
      const length = inlineText(node).length;
      const from = Math.max(0, range.start - cursor);
      const to = Math.min(length, range.end - cursor);
      cursor += length;
      if (
        node.type !== 'text' ||
        from >= to ||
        node.marks?.some((mark) => mark.type === 'highlight')
      ) {
        return [node];
      }
      const text = node.text ?? '';
      const marked: DocNode = {
        ...node,
        text: text.slice(from, to),
        marks: [...(node.marks ?? []), { type: 'highlight', attrs: { color: STRESSED } }],
      };
      return [
        ...(from > 0 ? [{ ...node, text: text.slice(0, from) }] : []),
        marked,
        ...(to < text.length ? [{ ...node, text: text.slice(to) }] : []),
      ];
    });
    return {
      ...doc,
      content: doc.content.map((node, at) =>
        at === index ? { ...block, content } : node,
      ),
    };
  }
  return null;
}
