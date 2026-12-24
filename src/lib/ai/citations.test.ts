import { describe, expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import {
  citationParts,
  findCitedBlock,
  numberPassages,
  resolveCitations,
  stripCitations,
  withoutCitations,
} from './citations';

const force = {
  noteId: 'force',
  title: 'Forces',
  doc: markdownToDoc('# Forces\n\nA force is a push.\n\n- newton\n- dyne'),
};
const work = {
  noteId: 'work',
  title: 'Work',
  doc: markdownToDoc('Work is force times distance.'),
  firstBlock: 7,
};

describe('numberPassages', () => {
  it('numbers across sources, skips headings, and offsets a window', () => {
    const { markdown, passages } = numberPassages([force, work]);
    expect(markdown[0]).toContain(
      '# Forces\n\n[#1]\nA force is a push.\n\n[#2]\n- newton',
    );
    expect(markdown[1]).toBe('[#3]\nWork is force times distance.');
    expect(passages.map(({ noteId, block }) => [noteId, block])).toEqual([
      ['force', 1],
      ['force', 2],
      ['work', 7],
    ]);
  });
});

describe('resolveCitations', () => {
  const { passages } = numberPassages([force, work]);

  it('keeps only references to something sent, renumbered as they are read', () => {
    const { answer, citations } = resolveCitations(
      'It is W = Fd [#3]. A push [#1, #3]. Invented [#42]. Unsourced. Zero [#0].',
      passages,
    );
    expect(answer).toBe('It is W = Fd[#1]. A push[#2][#1]. Invented. Unsourced. Zero.');
    expect(citations.map((citation) => citation.text)).toEqual([
      'Work is force times distance.',
      'A force is a push.',
    ]);
  });

  it('leaves other brackets alone', () => {
    const text = 'See [1], [[Forces]], [#tag] and [x](https://a.b).';
    expect(resolveCitations(text, passages).answer).toBe(text);
    expect(stripCitations(text)).toBe(text);
  });

  it('splits prose from numbers', () => {
    expect(citationParts('a[#1][#2] b')).toEqual(['a', 1, 2, ' b']);
  });
});

describe('withoutCitations', () => {
  it('never lets a marker or half of one through, however it is cut', () => {
    const text = 'Work [#3]. Then [#1][#2] more, see [here] and [#tag].';
    for (let size = 1; size <= text.length; size += 1) {
      const seen: string[] = [];
      const push = withoutCitations((token) => seen.push(token));
      for (let at = 0; at < text.length; at += size) push(text.slice(at, at + size));
      expect(seen.join('')).toBe('Work. Then more, see [here] and [#tag].');
      expect(seen.join('|')).not.toMatch(/\[#\d/);
    }
  });
});

describe('findCitedBlock', () => {
  const [, , cited] = numberPassages([force, { ...work, firstBlock: 0 }]).passages;

  it('follows the passage when the note grew above it', () => {
    expect(findCitedBlock(work.doc, cited!)).toBe(0);
    expect(
      findCitedBlock(markdownToDoc('New.\n\nWork is force times distance.'), cited!),
    ).toBe(1);
  });

  it('points nowhere once the passage was rewritten', () => {
    expect(findCitedBlock(markdownToDoc('Something else.'), cited!)).toBeNull();
  });
});
