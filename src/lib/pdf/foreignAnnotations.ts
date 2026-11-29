/**
 * Highlights made elsewhere (plan §5 item 2): the PDF's own annotation
 * dictionary, as Preview and an iPad write it, read into NotaBene's shape.
 *
 * Read through pdf.js, which the reader already loads, rather than a second
 * parser in Rust: security finding 12 is about parsing untrusted binaries in
 * the app's process, and pdf.js parses in its worker.
 *
 * Everything but `readForeignAnnotations` is pure, so the geometry and the
 * text recovery are tested without a PDF.
 */
import type { PdfAnnotationColor, PdfAnnotationRect } from '@/lib/schema';
import { loadPdfjs } from './loadPdfjs';

/** What NotaBene imports. Links, popups, ink and form fields are not notes. */
export const FOREIGN_SUBTYPES = [
  'Highlight',
  'Underline',
  'StrikeOut',
  'Text',
  'FreeText',
] as const;
export type ForeignSubtype = (typeof FOREIGN_SUBTYPES)[number];
const MARKUP = new Set<string>(['Highlight', 'Underline', 'StrikeOut']);

export interface ForeignAnnotation {
  /** Finds this annotation again on a re-import; see `foreignKey`. */
  key: string;
  subtype: ForeignSubtype;
  page: number;
  rects: PdfAnnotationRect[];
  /** The text under a highlight, or what a note or a text box says. */
  text: string;
  comment: string;
  color: PdfAnnotationColor;
}

/** A run of the page's text layer, in PDF user space. */
export interface TextRun {
  str: string;
  x: number;
  /** Baseline. */
  y: number;
  width: number;
  height: number;
  /** Width of each UTF-16 unit of `str`; see `charAdvances`. Equal without it. */
  advances?: number[];
}

/** The parts of a pdf.js annotation this reads. */
export interface RawAnnotation {
  subtype?: string;
  quadPoints?: ArrayLike<number> | null;
  rect?: ArrayLike<number> | null;
  contentsObj?: { str?: string } | null;
  color?: ArrayLike<number> | null;
  inReplyTo?: string | null;
}

export interface ForeignReadResult {
  annotations: ForeignAnnotation[];
  /** Highlights over no readable text — usually a scanned page. */
  unreadable: number;
}

/** No more than any single student file has a reason to hold. */
const MAX_ANNOTATIONS = 5_000;
const MAX_TEXT = 4_000;
const MAX_COMMENT = 4_000;

/**
 * `{subtype}:{page}:{boxes}`, the boxes rounded to whole points.
 *
 * pdf.js does not expose `/NM`, and the object number changes whenever Preview
 * rewrites the file, so the geometry is the identity — it is the one thing a
 * resave keeps. Whole points absorb a resave's float noise; the subtype keeps
 * an underline and a highlight on the same words apart.
 */
export function foreignKey(
  subtype: string,
  page: number,
  rects: PdfAnnotationRect[],
): string {
  const boxes = rects
    .map((rect) => [rect.x1, rect.y1, rect.x2, rect.y2].map(Math.round).join(','))
    .join(';');
  return `${subtype}:${page}:${boxes}`.slice(0, 300);
}

/** The reader's own swatches (`.nb-pdf-highlights` in `editor.css`). */
const PALETTE: [PdfAnnotationColor, [number, number, number]][] = [
  ['yellow', [255, 221, 63]],
  ['green', [93, 207, 126]],
  ['blue', [83, 165, 255]],
  ['pink', [246, 108, 166]],
];

/** The nearest of NotaBene's four highlight colours. Yellow when unsaid. */
export function nearestColor(
  color: ArrayLike<number> | null | undefined,
): PdfAnnotationColor {
  if (!color || color.length < 3) return 'yellow';
  const [r, g, b] = [color[0]!, color[1]!, color[2]!];
  let best: PdfAnnotationColor = 'yellow';
  let distance = Infinity;
  for (const [name, [pr, pg, pb]] of PALETTE) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < distance) {
      distance = d;
      best = name;
    }
  }
  return best;
}

/** pdf.js gives each quad as four corners; NotaBene keeps the box. */
export function quadBoxes(quadPoints: ArrayLike<number>): PdfAnnotationRect[] {
  const rects: PdfAnnotationRect[] = [];
  for (let i = 0; i + 7 < quadPoints.length; i += 8) {
    const xs = [
      quadPoints[i]!,
      quadPoints[i + 2]!,
      quadPoints[i + 4]!,
      quadPoints[i + 6]!,
    ];
    const ys = [
      quadPoints[i + 1]!,
      quadPoints[i + 3]!,
      quadPoints[i + 5]!,
      quadPoints[i + 7]!,
    ];
    rects.push({
      x1: Math.min(...xs),
      y1: Math.min(...ys),
      x2: Math.max(...xs),
      y2: Math.max(...ys),
    });
  }
  return rects;
}

function boxOf(rect: ArrayLike<number>): PdfAnnotationRect {
  return {
    x1: Math.min(rect[0]!, rect[2]!),
    y1: Math.min(rect[1]!, rect[3]!),
    x2: Math.max(rect[0]!, rect[2]!),
    y2: Math.max(rect[1]!, rect[3]!),
  };
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What pdf.js gives for a page's drawing operations. */
interface Operators {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

/** Font name → what a glyph reads as → its width, in thousandths of an em. */
export type GlyphWidths = Map<string, Map<string, number>>;

/**
 * The width of every glyph the page draws. The text layer only says how wide a
 * whole run is, and an equal share each cuts "fixes" to "ixes".
 */
export function glyphWidths(
  operators: Operators,
  ops: { setFont: number; showText: number },
): GlyphWidths {
  const fonts: GlyphWidths = new Map();
  let current: Map<string, number> | undefined;
  for (let i = 0; i < operators.fnArray.length; i += 1) {
    const args = operators.argsArray[i] as unknown[] | null;
    if (operators.fnArray[i] === ops.setFont) {
      const name = String(args?.[0]);
      current = fonts.get(name) ?? new Map<string, number>();
      fonts.set(name, current);
    } else if (operators.fnArray[i] === ops.showText && Array.isArray(args?.[0])) {
      for (const glyph of args[0] as ({ unicode?: string; width?: number } | null)[]) {
        // Numbers between the glyphs are kerning; they have no `unicode`.
        if (!glyph?.unicode || !(glyph.width! > 0)) continue;
        // As the text layer spells it: an "ﬁ" glyph is read as "fi".
        const key = glyph.unicode.normalize('NFKC');
        if (!current?.has(key)) current?.set(key, glyph.width!);
      }
    }
  }
  return fonts;
}

const LONGEST_LIGATURE = 3;

/**
 * How wide each character of a run is, adding up to the run's own width.
 *
 * What the glyphs leave over is the spaces' in a justified line; where that
 * would make a space absurd (a letterspaced heading) everything is scaled.
 * `undefined` when the font's widths are unknown.
 */
export function charAdvances(
  str: string,
  width: number,
  scale: number,
  widths: Map<string, number> | undefined,
): number[] | undefined {
  if (!widths?.size || !(scale > 0)) return undefined;
  const average = [...widths.values()].reduce((sum, w) => sum + w, 0) / widths.size;
  const advances: number[] = [];
  for (let i = 0; i < str.length;) {
    let size = LONGEST_LIGATURE;
    while (size > 0 && !(i + size <= str.length && widths.has(str.slice(i, i + size)))) {
      size -= 1;
    }
    const pair = /^[\ud800-\udbff][\udc00-\udfff]$/.test(str.slice(i, i + 2));
    if (pair && size <= 2) {
      const w = widths.get(str.slice(i, i + 2)) ?? average;
      advances.push((w * scale) / 1000, 0);
      i += 2;
    } else if (size > 0) {
      const w = widths.get(str.slice(i, i + size))!;
      for (let n = 0; n < size; n += 1) advances.push((w * scale) / 1000 / size);
      i += size;
    } else {
      const char = str[i]!;
      const w = char === ' ' ? 250 : /\p{M}/u.test(char) ? 0 : average;
      advances.push((w * scale) / 1000);
      i += 1;
    }
  }
  const natural = advances.reduce((sum, w) => sum + w, 0);
  if (!(natural > 0)) return undefined;
  const spaces = [...str].filter((char) => char === ' ').length;
  const spaceWidth = advances[str.indexOf(' ')] ?? 0;
  const extra = spaces ? (width - natural) / spaces : 0;
  if (spaces && spaceWidth + extra > 0.1 * scale && spaceWidth + extra < 1.2 * scale) {
    return advances.map((w, i) => (str[i] === ' ' ? w + extra : w));
  }
  return advances.map((w) => (w * width) / natural);
}

/**
 * The text a set of boxes covers, read from the page's text runs.
 *
 * A run counts for a box when most of its height is inside it; then only the
 * characters whose middle is horizontally inside the box are kept — a
 * highlight that starts mid-run starts mid-run here too. Boxes are
 * read top to bottom, as the lines they mark are.
 */
export function textUnder(runs: TextRun[], rects: PdfAnnotationRect[]): string {
  const lines = [...rects].sort((a, b) => b.y2 - a.y2 || a.x1 - b.x1);
  const parts: string[] = [];
  for (const rect of lines) {
    const inside = runs
      .filter((run) => {
        if (!run.str || run.width <= 0) return false;
        const bottom = run.y - run.height * 0.2;
        const top = run.y + run.height * 0.8;
        const overlap = Math.min(top, rect.y2) - Math.max(bottom, rect.y1);
        return overlap >= Math.min(top - bottom, rect.y2 - rect.y1) * 0.5;
      })
      .sort((a, b) => a.x - b.x);
    let line = '';
    let lastEnd: number | null = null;
    for (const run of inside) {
      let x = run.x;
      let piece = '';
      let start = 0;
      let end = 0;
      let kept = false;
      for (let i = 0; i < run.str.length; i += 1) {
        const advance = run.advances?.[i] ?? run.width / run.str.length;
        // No width of its own (the second half of a pair, a combining mark):
        // it goes where the character before it went.
        if (advance > 0 || i === 0) {
          kept = x + advance / 2 >= rect.x1 && x + advance / 2 <= rect.x2;
        }
        if (kept) {
          if (!piece) start = x;
          piece += run.str[i]!;
          end = x + advance;
        }
        x += advance;
      }
      if (!piece) continue;
      const gap = lastEnd === null ? 0 : start - lastEnd;
      line += lastEnd !== null && gap > run.height * 0.15 ? ` ${piece}` : piece;
      lastEnd = end;
    }
    if (line.trim()) parts.push(line.trim());
  }
  return clean(parts.join(' '));
}

/** One annotation, or `null` for one NotaBene does not import. `'unreadable'`
 * for a highlight with no text under it. */
export function toForeign(
  raw: RawAnnotation,
  page: number,
  runs: TextRun[],
): ForeignAnnotation | null | 'unreadable' {
  const subtype = raw.subtype ?? '';
  if (!(FOREIGN_SUBTYPES as readonly string[]).includes(subtype)) return null;
  // A reply belongs to the annotation it answers, which carries the thread.
  if (raw.inReplyTo) return null;
  const contents = clean(raw.contentsObj?.str ?? '');
  const color = nearestColor(raw.color);

  if (MARKUP.has(subtype)) {
    const rects = raw.quadPoints?.length
      ? quadBoxes(raw.quadPoints)
      : raw.rect && raw.rect.length >= 4
        ? [boxOf(raw.rect)]
        : [];
    if (!rects.length) return null;
    const text = textUnder(runs, rects).slice(0, MAX_TEXT);
    if (!text) return 'unreadable';
    return {
      key: foreignKey(subtype, page, rects),
      subtype: subtype as ForeignSubtype,
      page,
      rects,
      text,
      comment: contents.slice(0, MAX_COMMENT),
      color,
    };
  }

  // A sticky note or a text box: what it says is the annotation.
  if (!contents || !raw.rect || raw.rect.length < 4) return null;
  const rects = [boxOf(raw.rect)];
  return {
    key: foreignKey(subtype, page, rects),
    subtype: subtype as ForeignSubtype,
    page,
    rects,
    text: contents.slice(0, MAX_TEXT),
    comment: '',
    color,
  };
}

/** Every importable annotation in a PDF, in page order. */
export async function readForeignAnnotations(
  bytes: Blob,
  signal?: AbortSignal,
): Promise<ForeignReadResult> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await bytes.arrayBuffer()) });
  const annotations: ForeignAnnotation[] = [];
  let unreadable = 0;
  try {
    const document = await task.promise;
    for (let number = 1; number <= document.numPages; number += 1) {
      if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      const page = await document.getPage(number);
      const raw = (await page.getAnnotations({ intent: 'display' })) as RawAnnotation[];
      if (
        !raw.some((entry) =>
          (FOREIGN_SUBTYPES as readonly string[]).includes(entry.subtype ?? ''),
        )
      ) {
        continue;
      }
      // The text layer is only read for a page that has something to place.
      const content = await page.getTextContent();
      const widths = raw.some((entry) => MARKUP.has(entry.subtype ?? ''))
        ? glyphWidths(
            await page.getOperatorList({
              annotationMode: pdfjs.AnnotationMode.DISABLE,
            }),
            pdfjs.OPS,
          )
        : new Map<string, Map<string, number>>();
      const runs: TextRun[] = content.items.flatMap((item) =>
        'str' in item
          ? [
              {
                str: item.str,
                x: item.transform[4] as number,
                y: item.transform[5] as number,
                width: item.width,
                height: item.height || Math.hypot(item.transform[2], item.transform[3]),
                advances: charAdvances(
                  item.str,
                  item.width,
                  Math.hypot(item.transform[0], item.transform[1]),
                  widths.get(item.fontName),
                ),
              },
            ]
          : [],
      );
      for (const entry of raw) {
        const found = toForeign(entry, number, runs);
        if (found === 'unreadable') unreadable += 1;
        else if (found) annotations.push(found);
        if (annotations.length >= MAX_ANNOTATIONS) return { annotations, unreadable };
      }
    }
    return { annotations, unreadable };
  } finally {
    await task.destroy();
  }
}
