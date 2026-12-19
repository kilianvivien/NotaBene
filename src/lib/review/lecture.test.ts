import { describe, expect, it } from 'vitest';
import type { DocNode, NoteDoc } from '@/lib/schema';
import {
  appendedTranscript,
  findQuote,
  findUnit,
  locatorFor,
  noteUnits,
  transcriptSections,
  type MissedPoint,
} from './lecture';
import { highlightStressed, insertMissedPoints } from './oracle';
import { reviewWindows } from './windows';

const p = (text: string, offsetMs?: number, recordingId = 'rec'): DocNode => ({
  type: 'paragraph',
  ...(offsetMs === undefined
    ? {}
    : { attrs: { audioAnchor: { recordingId, offsetMs } } }),
  content: [{ type: 'text', text }],
});
const h = (text: string): DocNode => ({
  type: 'heading',
  attrs: { level: 2 },
  content: [{ type: 'text', text }],
});
const doc = (...content: DocNode[]): NoteDoc => ({ type: 'doc', content });
const point = (after: MissedPoint['after'], offsetMs = 0): MissedPoint => ({
  id: `m${offsetMs}`,
  after,
  recordingId: 'rec',
  offsetMs,
  text: 'A point with [[a link]] and https://x.test',
});

const appended = (heading: string) => [
  h(heading),
  p('12:30 · French · transcribed on this Mac'),
  p('Spoken one.', 1_000),
  p('Spoken two, remember this.', 9_000),
];

describe('telling the notes from the transcript', () => {
  it.each(['Transcript', 'Transcription'])('separates an appended %s', (heading) => {
    const note = doc(p('Mine', 500), ...appended(heading), p('Typed afterwards'));
    expect(noteUnits(note).map((unit) => unit.text)).toEqual([
      'Mine',
      'Typed afterwards',
    ]);
    expect(appendedTranscript(note, 'rec')).toEqual([
      { startMs: 1_000, text: 'Spoken one.' },
      { startMs: 9_000, text: 'Spoken two, remember this.' },
    ]);
    expect(appendedTranscript(note, 'other')).toEqual([]);
  });

  it('does not take a heading the student wrote for a transcript', () => {
    expect(
      transcriptSections(doc(h('Transcript'), p('mine', 10), p('also', 20))),
    ).toEqual([]);
    expect(transcriptSections(doc(h('Transcript'), p('mine'), p('also', 20)))).toEqual(
      [],
    );
  });

  it('stops at the next heading and ignores other recordings', () => {
    const note = doc(
      ...appended('Transcript'),
      p('later', 3_000, 'rec2'),
      h('Next'),
      p('x', 1),
    );
    expect(appendedTranscript(note, 'rec')).toHaveLength(2);
    expect(noteUnits(note).map((unit) => unit.text)).toEqual(['later', 'Next', 'x']);
  });

  it('uses the last transcript of a recording transcribed twice', () => {
    const second = [h('Transcript'), p('0:30 · x'), p('Better.', 5)];
    expect(appendedTranscript(doc(...appended('Transcript'), ...second), 'rec')).toEqual([
      { startMs: 5, text: 'Better.' },
    ]);
  });
});

describe('insertMissedPoints', () => {
  const list: DocNode = {
    type: 'bulletList',
    content: [
      { type: 'listItem', content: [p('bullet one', 100)] },
      { type: 'listItem', content: [p('bullet two', 200)] },
    ],
  };
  const note = doc(p('First', 0), list, p('Last', 900));
  const units = noteUnits(note);

  it('only inserts: every block comes back untouched and in order', () => {
    const { doc: next } = insertMissedPoints(
      note,
      [point(locatorFor(units[3]!), 950), point(locatorFor(units[1]!), 150)],
      'From the lecture',
    );
    expect(next.content.filter((node) => note.content.includes(node))).toEqual(
      note.content,
    );
    expect(next.content.map((node) => node.type)).toEqual([
      'paragraph',
      'bulletList',
      'callout',
      'paragraph',
      'callout',
    ]);
  });

  it('anchors the paragraph inside, and keeps what was said as plain text', () => {
    const { doc: next } = insertMissedPoints(
      note,
      [point(null, 61_000)],
      'From the lecture',
    );
    expect(next.content[0]).toEqual({
      type: 'callout',
      attrs: { kind: 'info' },
      content: [
        {
          type: 'paragraph',
          attrs: { audioAnchor: { recordingId: 'rec', offsetMs: 61_000 } },
          content: [
            { type: 'text', text: 'From the lecture · 1:01', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' — A point with [[a link]] and https://x.test' },
          ],
        },
      ],
    });
  });

  it('skips a point whose block is gone instead of guessing', () => {
    const gone = insertMissedPoints(
      doc(p('Entirely rewritten')),
      [point(locatorFor(units[0]!), 5)],
      'L',
    );
    expect(gone.skipped).toEqual(['m5']);
    expect(gone.doc.content).toHaveLength(1);
  });

  it('follows a block by its anchor once its words were corrected, or by its words', () => {
    const edited = noteUnits(doc(p('New intro'), p('First, corrected', 0), p('Last')));
    expect(findUnit(edited, locatorFor(units[0]!))?.text).toBe('First, corrected');
    expect(findUnit(edited, locatorFor(units[3]!))?.text).toBe('Last');
  });
});

describe('stressed moments', () => {
  it('finds a quote despite case, spacing, curly quotes and end punctuation', () => {
    const text = 'Bon. C’est  à retenir, vraiment.';
    const range = findQuote(text, "« c'est à RETENIR »")!;
    expect(text.slice(range.start, range.end)).toBe('C’est  à retenir');
    expect(findQuote(text, 'pas dit')).toBeNull();
    expect(findQuote(text, '…')).toBeNull();
  });

  it('marks only the transcript, across text nodes, keeping doubtful words', () => {
    const doubtful = [{ type: 'highlight', attrs: { color: 'var(--nb-mark)' } }];
    const said = p('', 9_000);
    said.content = [
      { type: 'text', text: 'Well, remember ' },
      { type: 'text', text: 'this', marks: doubtful },
      { type: 'text', text: ' always.' },
    ];
    const mine = p('Well, remember this always.', 9_000);
    const note = doc(mine, h('Transcript'), p('1:00 · x'), said);
    const next = highlightStressed(note, {
      recordingId: 'rec',
      startMs: 9_000,
      quote: 'remember this always',
    })!;
    expect(next.content[0]).toBe(mine);
    const stressed = [{ type: 'highlight', attrs: { color: 'var(--nb-mark-stressed)' } }];
    expect(next.content[3]!.content).toEqual([
      { type: 'text', text: 'Well, ' },
      { type: 'text', text: 'remember ', marks: stressed },
      { type: 'text', text: 'this', marks: doubtful },
      { type: 'text', text: ' always', marks: stressed },
      { type: 'text', text: '.' },
    ]);
    expect(
      highlightStressed(doc(mine), {
        recordingId: 'rec',
        startMs: 9_000,
        quote: 'remember',
      }),
    ).toBeNull();
  });
});

describe('reviewWindows', () => {
  const said = Array.from({ length: 60 }, (_, index) => ({
    startMs: index * 30_000,
    text: `Sentence ${index} ${'word '.repeat(20)}`.trim(),
  }));
  const budget = { saidChars: 1_500, noteChars: 700, slideChars: 300 };

  it('keeps every sentence exactly once, within budget', () => {
    const units = noteUnits(
      doc(...said.map((_, i) => p(`Block ${i}`, i * 30_000 + 5_000))),
    );
    const windows = reviewWindows(units, said, 'rec', budget);
    expect(windows.flatMap((window) => window.said.map((piece) => piece.text))).toEqual(
      said.map((entry) => entry.text),
    );
    for (const window of windows) {
      expect(window.said.reduce((n, s) => n + s.text.length, 0)).toBeLessThanOrEqual(
        1_500,
      );
      expect(window.units.reduce((n, u) => n + u.text.length, 0)).toBeLessThanOrEqual(
        700,
      );
      expect(window.units.length).toBeGreaterThan(0);
    }
    // The blocks beside a stretch, not the start of the note.
    expect(windows.at(-1)!.units.at(-1)!.unit.text).toBe('Block 59');
    expect(windows.at(-1)!.units[0]!.unit.index).toBeGreaterThan(30);
  });

  it('cuts where the student started a new block', () => {
    const units = noteUnits(doc(p('a', 0), p('b', 8 * 30_000)));
    const windows = reviewWindows(units, said.slice(0, 16), 'rec', budget);
    expect(windows[1]!.said[0]!.startMs).toBe(8 * 30_000);
  });

  it('compares every window with all of a note typed without a recording', () => {
    const units = noteUnits(doc(p('one'), p('two'), p('three', 5, 'another recording')));
    for (const window of reviewWindows(units, said, 'rec', budget)) {
      expect(window.units.map((entry) => entry.unit.index)).toEqual([0, 1, 2]);
    }
  });

  it('bounds a long unanchored note instead of resending it whole', () => {
    const units = noteUnits(
      doc(...Array.from({ length: 200 }, () => p('x'.repeat(300)))),
    );
    const [window] = reviewWindows(units, said, 'rec', budget);
    const shown = window!.units.reduce((n, u) => n + u.text.length, 0);
    expect(shown).toBeLessThanOrEqual(700);
  });

  it('carries the slides its own blocks name, once each and within budget', () => {
    const slide = (page: number) => ({ attachmentId: 'deck', page });
    const units = noteUnits(doc(p('a', 0), p('b', 5_000), p('c', 10 * 60_000))).map(
      (unit, index) => ({ ...unit, slide: slide(index < 2 ? 1 : 2) }),
    );
    const texts = new Map([
      ['deck@1', 'x'.repeat(900)],
      ['deck@2', 'last slide'],
    ]);
    const windows = reviewWindows(units, said, 'rec', budget, texts);
    expect(windows[0]!.slides[0]).toMatch(/^x+…$/);
    for (const { slides } of windows) {
      expect(new Set(slides).size).toBe(slides.length);
      expect(slides.join('').length).toBeLessThanOrEqual(300);
    }
    expect(windows.at(-1)!.slides).toContain('last slide');
    // No text for any of them, and nothing is made up.
    expect(reviewWindows(units, said, 'rec', budget)[0]!.slides).toEqual([]);
  });

  it('cuts one giant paragraph rather than dropping its end', () => {
    const giant = [{ startMs: 0, text: 'mot '.repeat(2_000).trim() }];
    const windows = reviewWindows([], giant, 'rec', budget);
    const words = windows.flatMap((w) => w.said.flatMap((s) => s.text.split(' ')));
    expect(words).toHaveLength(2_000);
  });
});
