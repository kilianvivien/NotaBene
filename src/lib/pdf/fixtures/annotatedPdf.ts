/**
 * A small PDF written by hand, annotated as Preview would annotate it: a
 * highlight with a note, an underline, a sticky note, and a link that must be
 * ignored. Test-only; built here so no binary lives in the repository.
 *
 * The text sits at known positions (Helvetica 12 pt, measured by pdf.js with
 * the standard font's metrics), so the QuadPoints can be laid over known
 * lines.
 */
export interface AnnotatedPdfOptions {
  /** Changes the highlight's note, as a second session in Preview would. */
  highlightNote?: string;
  /** Leaves the underline out, as deleting it in Preview would. */
  withoutUnderline?: boolean;
  /** Puts the highlight on "fixes carbon" alone, by Helvetica's own widths. */
  highlightWords?: boolean;
  /** No annotations at all: the original of a file annotated elsewhere. */
  blank?: boolean;
}

const LINE_1 = 'Rubisco fixes carbon in the stroma.';
const LINE_2 = 'Light reactions happen in the thylakoid.';

export function annotatedPdf(options: AnnotatedPdfOptions = {}): Uint8Array {
  const note = options.highlightNote ?? 'Key enzyme';
  const content = `BT /F1 12 Tf 72 700 Td (${LINE_1}) Tj 0 -20 Td (${LINE_2}) Tj ET`;
  // Line 1's baseline is y=700 and line 2's y=680; 12 pt text spans about
  // y-2.4 to y+9.6. The highlight covers all of line 1, the underline line 2.
  const [x1, x2] = options.highlightWords ? [118.68, 183.37] : [70, 290];
  const all = [
    `<< /Type /Annot /Subtype /Highlight /Rect [${x1} 696 ${x2} 712] /C [1 0.9 0]
       /QuadPoints [${x1} 712 ${x2} 712 ${x1} 696 ${x2} 696] /Contents (${note}) /NM (hl-1) >>`,
    options.withoutUnderline
      ? null
      : `<< /Type /Annot /Subtype /Underline /Rect [70 676 310 692] /C [0.2 0.6 1]
       /QuadPoints [70 692 310 692 70 676 310 676] >>`,
    `<< /Type /Annot /Subtype /Text /Rect [400 700 420 720] /Contents (Ask about C4 plants) /C [1 0.4 0.7] >>`,
    `<< /Type /Annot /Subtype /Link /Rect [72 600 200 612] /A << /S /URI /URI (https://example.org) >> >>`,
  ].filter((entry): entry is string => entry !== null);
  const annots = options.blank ? [] : all;

  const objects: string[] = [];
  const first = 6;
  const annotRefs = annots.map((_, index) => `${first + index} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objects.push(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [${annotRefs}] >>`,
  );
  objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  objects.push(...annots);

  let body = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

export const ANNOTATED_LINES = [LINE_1, LINE_2] as const;
