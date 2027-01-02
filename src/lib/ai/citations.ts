/**
 * References from an answer to the passages it was given.
 *
 * Each block sent to the model carries a number on the line above it. The
 * answer may refer to those numbers, and only code decides what a reference
 * is worth: one that names nothing that was sent is removed before the
 * student sees it, so a number on screen always opens a passage the model
 * really had. Whether the passage supports the sentence is for the student to
 * judge, which is why it opens.
 *
 * The mark is `[^12]` rather than `[12]`: notes hold arrays, intervals and
 * bibliography numbers, and web evidence is cited with plain brackets.
 */
import { docToMarkdown } from '@/editor/markdown';
import type { DocNode, NoteDoc } from '@/lib/schema';

/** One block of a note, as it was sent. */
export interface Passage {
  noteId: string;
  title: string;
  /** Zero-based top-level block in the whole note. */
  index: number;
  /** The block itself, to find it again in a note edited since. */
  node: DocNode;
}

export interface NumberedSources {
  /** One body per source, in order. */
  markdown: string[];
  /** Passage `n` is `passages[n - 1]`. */
  passages: Passage[];
}

/** What a number costs the prompt, with its line. */
export const MARK_TOKENS = 4;

export function numberPassages(
  sources: {
    noteId: string;
    title: string;
    doc: NoteDoc;
    /** Where `doc` starts in the note, when only a part of it is sent. */
    startBlock?: number;
  }[],
): NumberedSources {
  const passages: Passage[] = [];
  const markdown = sources.map(({ noteId, title, doc, startBlock = 0 }) =>
    doc.content
      .flatMap((node, at) => {
        const text = docToMarkdown({ type: 'doc', content: [node] }).trim();
        if (!text) return [];
        // A heading names what follows. It says nothing worth citing.
        if (node.type === 'heading' || node.type === 'horizontalRule') return [text];
        passages.push({ noteId, title, index: startBlock + at, node });
        return [`[^${passages.length}]\n${text}`];
      })
      .join('\n\n'),
  );
  return { markdown, passages };
}

/** `[^3]`, and the forms models drift into: `[^3, 5]`, `[^3, ^5]`. */
const MARK = /[ \t]*\[\^\s*(\d+(?:\s*[,;]\s*\^?\s*\d+)*)\s*\]/g;
/** Code is the student's or the model's own text: `[^3]` is a regex there. */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/;

function replaceMarks(markdown: string, replace: (numbers: number[]) => string): string {
  return markdown
    .split(CODE)
    .map((part, at) =>
      at % 2
        ? part
        : part.replace(MARK, (_, list: string) =>
            replace((list.match(/\d+/g) ?? []).map(Number)),
          ),
    )
    .join('');
}

export interface CitedAnswer {
  /** The answer without any reference: for history, copying and notes. */
  answer: string;
  /** The same with `[^1]`, `[^2]`… in order of appearance. */
  cited: string;
  /** Reference `n` is `citations[n - 1]`. */
  citations: Passage[];
}

export function resolveCitations(raw: string, passages: Passage[]): CitedAnswer {
  const order: number[] = [];
  const cited = replaceMarks(raw, (numbers) =>
    [...new Set(numbers)]
      .filter((number) => passages[number - 1])
      .map((number) => {
        if (!order.includes(number)) order.push(number);
        return `[^${order.indexOf(number) + 1}]`;
      })
      .join(''),
  );
  return {
    answer: withoutMarks(raw),
    cited,
    citations: order.map((number) => passages[number - 1]!),
  };
}

export function withoutMarks(markdown: string): string {
  return replaceMarks(markdown, () => '');
}

/** An answer still arriving: its references are not checked yet, and the last
 * one may be half written. */
export function streamedText(markdown: string): string {
  return withoutMarks(markdown).replace(/[ \t]*\[(?:\^[\d\s,;^]*)?$/, '');
}
