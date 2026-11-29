import { describe, expect, it, vi } from 'vitest';

// The real parser, on a real file: what matters is what pdf.js hands back for
// Preview's dictionaries, which a mock would only restate. The legacy build
// runs in Node without a worker URL.
vi.mock('@/lib/pdf/loadPdfjs', () => ({
  loadPdfjs: async () => import('pdfjs-dist/legacy/build/pdf.mjs'),
}));

const {
  foreignKey,
  nearestColor,
  quadBoxes,
  readForeignAnnotations,
  textUnder,
  toForeign,
} = await import('./foreignAnnotations');
const { annotatedPdf } = await import('./fixtures/annotatedPdf');

// jsdom's Blob has no arrayBuffer(); the desktop's WebKit and Chromium do.
const blob = (bytes: Uint8Array) =>
  ({
    arrayBuffer: async () => bytes.slice().buffer,
    type: 'application/pdf',
  }) as unknown as Blob;

describe('reading a PDF’s own annotations', () => {
  it('imports a highlight with its note, an underline and a sticky note, and no link', async () => {
    const { annotations, unreadable } = await readForeignAnnotations(
      blob(annotatedPdf()),
    );
    expect(unreadable).toBe(0);
    expect(annotations.map((entry) => entry.subtype)).toEqual([
      'Highlight',
      'Underline',
      'Text',
    ]);

    const [highlight, underline, sticky] = annotations;
    expect(highlight).toMatchObject({
      page: 1,
      text: 'Rubisco fixes carbon in the stroma.',
      comment: 'Key enzyme',
      color: 'yellow',
    });
    expect(highlight!.rects).toEqual([{ x1: 70, y1: 696, x2: 290, y2: 712 }]);
    expect(underline).toMatchObject({
      text: 'Light reactions happen in the thylakoid.',
      color: 'blue',
    });
    expect(sticky).toMatchObject({
      text: 'Ask about C4 plants',
      comment: '',
      color: 'pink',
    });
  });

  it('gives the same keys for the same file, and keeps a key when only the note changes', async () => {
    const first = await readForeignAnnotations(blob(annotatedPdf()));
    const again = await readForeignAnnotations(blob(annotatedPdf()));
    const edited = await readForeignAnnotations(
      blob(annotatedPdf({ highlightNote: 'Rate limiting' })),
    );
    expect(again.annotations.map((entry) => entry.key)).toEqual(
      first.annotations.map((entry) => entry.key),
    );
    expect(edited.annotations[0]!.key).toBe(first.annotations[0]!.key);
    expect(edited.annotations[0]!.comment).toBe('Rate limiting');
  });
});

describe('the pure parts', () => {
  it('keys by subtype, page and geometry rounded to whole points', () => {
    const rects = [{ x1: 70.0004, y1: 695.9996, x2: 290.2, y2: 712 }];
    expect(foreignKey('Highlight', 3, rects)).toBe('Highlight:3:70,696,290,712');
    expect(foreignKey('Underline', 3, rects)).not.toBe(foreignKey('Highlight', 3, rects));
  });

  it('maps a colour to the nearest of the four, and none to yellow', () => {
    expect(nearestColor([255, 230, 0])).toBe('yellow');
    expect(nearestColor([60, 200, 80])).toBe('green');
    expect(nearestColor([50, 150, 255])).toBe('blue');
    expect(nearestColor([255, 100, 180])).toBe('pink');
    expect(nearestColor(null)).toBe('yellow');
  });

  it('turns each quad into its box', () => {
    expect(
      quadBoxes([
        70, 712, 290, 712, 70, 696, 290, 696, 72, 692, 150, 692, 72, 676, 150, 676,
      ]),
    ).toEqual([
      { x1: 70, y1: 696, x2: 290, y2: 712 },
      { x1: 72, y1: 676, x2: 150, y2: 692 },
    ]);
  });

  it('keeps only the characters a box covers, and reads boxes top to bottom', () => {
    const runs = [
      { str: 'alpha beta gamma', x: 0, y: 100, width: 160, height: 10 },
      { str: 'delta epsilon', x: 0, y: 80, width: 130, height: 10 },
    ];
    // "beta gamma" is characters 6–16: x 60–160. "delta" is 0–5: x 0–50.
    const text = textUnder(runs, [
      { x1: 0, y1: 78, x2: 50, y2: 90 },
      { x1: 60, y1: 98, x2: 160, y2: 110 },
    ]);
    expect(text).toBe('beta gamma delta');
  });

  it('counts a highlight over nothing readable, and ignores replies and other kinds', () => {
    const quad = [0, 10, 10, 10, 0, 0, 10, 0];
    expect(toForeign({ subtype: 'Highlight', quadPoints: quad }, 1, [])).toBe(
      'unreadable',
    );
    expect(toForeign({ subtype: 'Ink', rect: [0, 0, 1, 1] }, 1, [])).toBeNull();
    expect(
      toForeign(
        {
          subtype: 'Text',
          rect: [0, 0, 1, 1],
          contentsObj: { str: 'Yes' },
          inReplyTo: '9R',
        },
        1,
        [],
      ),
    ).toBeNull();
    expect(
      toForeign({ subtype: 'Text', rect: [0, 0, 1, 1], contentsObj: { str: '' } }, 1, []),
    ).toBeNull();
  });
});
