/**
 * Which passage each sentence of an answer rests on.
 *
 * Every passage that goes to the model carries a number, `[#12]`, and the
 * model is asked to repeat it after what it takes from there. The number is all
 * it is trusted with: a reference is kept only when it names a passage this
 * prompt really contained, and where it leads is looked up here, never read out
 * of the answer. A sentence with no reference shows none — an unsupported claim
 * must look unsupported.
 *
 * Pure, like `retrieval.ts`: opening a citation is `openCitationCommand`.
 */
import { docToMarkdown } from '@/editor/markdown';
import type { DocNode, NoteDoc } from '@/lib/schema';

/** A place in a note that an answer pointed at. */
export interface AskCitation {
  noteId: string;
  title: string;
  /** Zero-based top-level block, as the note was when it was sent. */
  block: number;
  /** The block's opening words: the tooltip, and how the block is found again
   * if the note has been edited since. */
  text: string;
}

export interface CitableSource {
  noteId: string;
  title: string;
  doc: NoteDoc;
  /** Where `doc` starts in the note, when only a window of it is sent. */
  firstBlock?: number;
}

/** What a marker costs in the prompt, newline included: `[#120]\n`. */
export const MARKER_CHARS = 7;

const TEXT_CHARS = 240;
/** One bracket, however many numbers a model packs into it. */
const MARKER = /[ \t]*\[#\d+(?:\s*[,;]\s*#?\d+)*\]/g;
/** The end of a stream that may still turn out to be a marker. */
const OPEN_MARKER = /[ \t]*(?:\[(?:#[\d\s,;#]*)?)?$/;
/** Added to a prompt copy by `lectureMoment`; not in the note. */
const MOMENT = /^\[Transcript [^\]]*\] /;

/** The words of one block, with its inner blocks kept apart. */
export function passageText(node: DocNode): string {
  const read = (current: DocNode): string => {
    if (current.type === 'text') return current.text ?? '';
    if (current.type === 'hardBreak') return ' ';
    if (current.type === 'wikiLink')
      return String(current.attrs?.label || current.attrs?.title || '');
    if (typeof current.attrs?.latex === 'string') return current.attrs.latex;
    const parts = (current.content ?? []).map(read);
    const inline = current.content?.some((child) => child.type === 'text');
    return parts.join(inline ? '' : ' ');
  };
  return read(node).replace(/\s+/g, ' ').trim().replace(MOMENT, '').slice(0, TEXT_CHARS);
}

/** Headings and rules say nothing a sentence could rest on. */
function citable(node: DocNode, markdown: string): boolean {
  return node.type !== 'heading' && node.type !== 'horizontalRule' && markdown !== '';
}

/**
 * Number the passages of every source in one sequence. `passages[n - 1]` is
 * where `[#n]` leads.
 */
export function numberPassages(sources: CitableSource[]): {
  markdown: string[];
  passages: AskCitation[];
} {
  const passages: AskCitation[] = [];
  const markdown = sources.map((source) =>
    source.doc.content
      .map((node, index) => {
        const block = docToMarkdown({ type: 'doc', content: [node] }).trim();
        if (!citable(node, block)) return block;
        passages.push({
          noteId: source.noteId,
          title: source.title,
          block: (source.firstBlock ?? 0) + index,
          text: passageText(node),
        });
        return `[#${passages.length}]\n${block}`;
      })
      .filter(Boolean)
      .join('\n\n'),
  );
  return { markdown, passages };
}

function markerNumbers(marker: string): number[] {
  return [...marker.matchAll(/\d+/g)].map((match) => Number(match[0]));
}

/**
 * Keep the references that lead somewhere, renumbered from 1 in the order they
 * are read. In the result `[#n]` always means `citations[n - 1]`.
 */
export function resolveCitations(
  answer: string,
  passages: AskCitation[],
): { answer: string; citations: AskCitation[] } {
  const citations: AskCitation[] = [];
  const shown = new Map<number, number>();
  const text = answer.replace(MARKER, (marker) =>
    [...new Set(markerNumbers(marker))]
      .flatMap((sent) => {
        const passage = passages[sent - 1];
        if (!passage) return [];
        let number = shown.get(sent);
        if (!number) {
          number = citations.push(passage);
          shown.set(sent, number);
        }
        return [`[#${number}]`];
      })
      .join(''),
  );
  return { answer: text, citations };
}

/** The answer as prose: what is copied, saved as a note, or sent back as
 * history, where last turn's numbers would name this turn's passages. */
export function stripCitations(answer: string): string {
  return answer.replace(MARKER, '');
}

/** Split resolved text into prose and the citation numbers between it. */
export function citationParts(text: string): (string | number)[] {
  const parts: (string | number)[] = [];
  let end = 0;
  for (const match of text.matchAll(MARKER)) {
    if (match.index > end) parts.push(text.slice(end, match.index));
    parts.push(...markerNumbers(match[0]));
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

/**
 * Streamed text without its markers. They mean nothing until the whole answer
 * is in and checked, and half of one (`[#1`) must not flash past, so what might
 * be the start of a marker waits for the next token.
 */
export function withoutCitations(
  onToken: (token: string) => void,
): (token: string) => void {
  let held = '';
  return (token) => {
    const text = stripCitations(held + token);
    const open = OPEN_MARKER.exec(text);
    const end = open ? open.index : text.length;
    held = text.slice(end);
    if (end > 0) onToken(text.slice(0, end));
  };
}

/**
 * The cited block in the note as it is now, or `null` when it is gone. The same
 * words at the same place first, then the nearest block that has them: an edit
 * higher up moves every index below it.
 */
export function findCitedBlock(doc: NoteDoc, citation: AskCitation): number | null {
  const at = doc.content[citation.block];
  if (at && passageText(at) === citation.text) return citation.block;
  if (!citation.text) return null;
  let best: number | null = null;
  doc.content.forEach((node, index) => {
    if (passageText(node) !== citation.text) return;
    if (
      best === null ||
      Math.abs(index - citation.block) < Math.abs(best - citation.block)
    )
      best = index;
  });
  return best;
}
