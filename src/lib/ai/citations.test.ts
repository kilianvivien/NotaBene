import { describe, expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import {
  numberPassages,
  resolveCitations,
  streamedText,
  withoutMarks,
} from './citations';

const source = (noteId: string, markdown: string, startBlock?: number) => ({
  noteId,
  title: noteId,
  doc: markdownToDoc(markdown),
  startBlock,
});

describe('numberPassages', () => {
  it('numbers every block but headings, across notes, by its place in the note', () => {
    const { markdown, passages } = numberPassages([
      source('a', '# Light\n\nPlants eat light.\n\n- one\n- two'),
      source('b', 'A window of the note.', 7),
    ]);
    expect(markdown[0]).toBe('# Light\n\n[^1]\nPlants eat light.\n\n[^2]\n- one\n- two');
    expect(markdown[1]).toBe('[^3]\nA window of the note.');
    expect(passages.map(({ noteId, index }) => [noteId, index])).toEqual([
      ['a', 1],
      ['a', 2],
      ['b', 7],
    ]);
  });
});

describe('resolveCitations', () => {
  const { passages } = numberPassages([source('a', 'One.\n\nTwo.\n\nThree.')]);

  it('keeps only what was sent, renumbered as it appears', () => {
    const { answer, cited, citations } = resolveCitations(
      'Third.[^3] First and third.[^1, 3] Invented. [^9] Plain.',
      passages,
    );
    expect(cited).toBe('Third.[^1] First and third.[^2][^1] Invented. Plain.');
    expect(answer).toBe('Third. First and third. Invented. Plain.');
    expect(citations.map(({ index }) => index)).toEqual([2, 0]);
  });

  it('leaves code, arrays and web references alone', () => {
    const text = 'Web [1], `[^1]` and\n\n```\n/[^1]/\n```';
    expect(resolveCitations(text, passages)).toEqual({
      answer: text,
      cited: text,
      citations: [],
    });
  });

  it('removes every reference when no passage was numbered', () => {
    expect(resolveCitations('Yes.[^1]', []).cited).toBe('Yes.');
  });
});

it('hides references while an answer arrives, half-written ones too', () => {
  expect(streamedText('Done.[^1] Going [^1')).toBe('Done. Going');
  expect(streamedText('A list [')).toBe('A list');
  expect(withoutMarks('x[^1][^2]')).toBe('x');
});
