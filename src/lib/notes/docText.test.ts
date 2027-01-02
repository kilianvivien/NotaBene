import { describe, expect, it } from 'vitest';
import { deriveTitle, docHasFeature, docStats, docWords, flattenDoc } from './docText';
import type { NoteDoc } from '@/lib/schema';

const doc: NoteDoc = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Limits' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'A limit describes ' },
        { type: 'text', marks: [{ type: 'bold' }], text: 'approach' },
        { type: 'text', text: '.' },
      ],
    },
    { type: 'math', attrs: { latex: '\\lim_{x \\to 0}' } },
    { type: 'image', attrs: { assetId: 'abc', caption: 'Epsilon-delta diagram' } },
  ],
};

describe('docWords', () => {
  const text = (value: string) => ({ type: 'text', text: value });
  const blocks = [
    { type: 'paragraph', content: [text('two words')] },
    { type: 'paragraph', content: [text('  spaced   out ')] },
    { type: 'paragraph' },
    { type: 'heading', attrs: { level: 1 }, content: [text('Title')] },
    { type: 'image', attrs: { caption: 'a caption' } },
    { type: 'image', attrs: { caption: '' } },
    { type: 'image', attrs: { caption: ' ' } },
    { type: 'mathBlock', attrs: { latex: 'x+1' } },
    { type: 'bulletList', content: [{ type: 'listItem', content: [text('item')] }] },
  ];

  it('counts what docStats counts, whatever stands beside what', () => {
    for (const a of blocks)
      for (const b of blocks)
        for (const c of blocks) {
          const note: NoteDoc = { type: 'doc', content: [a, b, c] };
          expect(docWords(note), JSON.stringify(note)).toBe(docStats(note).words);
        }
  });

  it('reads only the block that was replaced', () => {
    let reads = 0;
    const watched = {
      type: 'paragraph',
      get content() {
        reads++;
        return [text('one two three')];
      },
    };
    expect(docWords({ type: 'doc', content: [watched, blocks[0]!] })).toBe(5);
    const first = reads;
    expect(docWords({ type: 'doc', content: [watched, blocks[3]!] })).toBe(4);
    expect(reads).toBe(first);
  });
});

describe('flattenDoc', () => {
  it('joins inline runs and breaks between blocks', () => {
    expect(flattenDoc(doc)).toBe(
      'Limits\nA limit describes approach.\n\\lim_{x \\to 0}Epsilon-delta diagram',
    );
  });

  it('includes LaTeX so formulas are searchable', () => {
    expect(flattenDoc(doc)).toContain('\\lim_{x \\to 0}');
  });

  it('includes image captions', () => {
    expect(flattenDoc(doc)).toContain('Epsilon-delta diagram');
  });
});

describe('docHasFeature', () => {
  it('finds nested nodes', () => {
    const nested: NoteDoc = {
      type: 'doc',
      content: [{ type: 'callout', content: [{ type: 'table', content: [] }] }],
    };
    expect(docHasFeature(nested, 'table')).toBe(true);
    expect(docHasFeature(nested, 'drawing')).toBe(false);
  });

  it('treats both drawing node names as drawings', () => {
    const drawing: NoteDoc = { type: 'doc', content: [{ type: 'excalidraw' }] };
    expect(docHasFeature(drawing, 'drawing')).toBe(true);
  });
});

describe('deriveTitle', () => {
  it('borrows the first line when the student never titled the note', () => {
    expect(deriveTitle(doc, 'Untitled')).toBe('Limits');
  });

  it('falls back when the document is empty', () => {
    expect(deriveTitle({ type: 'doc', content: [] }, 'Untitled')).toBe('Untitled');
  });
});

describe('docStats', () => {
  it('counts words and estimates reading time', () => {
    const stats = docStats(doc);
    expect(stats.words).toBeGreaterThan(0);
    expect(stats.readingMinutes).toBeGreaterThanOrEqual(1);
  });
});
