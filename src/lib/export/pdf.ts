/**
 * A default import, and it has to be.
 *
 * `pdfmake/build/pdfmake.js` is a CommonJS bundle that defines `createPdf` and
 * `addVirtualFileSystem` as **non-enumerable** properties of `module.exports`.
 * Vite builds an ES namespace object for `import * as` by enumerating those
 * exports, so the two functions this file needs are the two it does not get —
 * `pdfMake.addVirtualFileSystem is not a function`, at import time, which took
 * PDF export down with it. The default import binds `module.exports` itself,
 * non-enumerables included.
 */
import pdfMake from 'pdfmake/build/pdfmake';
import pdfFonts from 'pdfmake/build/vfs_fonts';
import type {
  Content,
  ContentText,
  Style,
  TableCell,
  TDocumentDefinitions,
} from 'pdfmake/interfaces';
import { svgSize } from '@/lib/mindmap/svg';
import type { DocNode, Note } from '@/lib/schema';
import { documentNoteReferences, type DocumentNoteReference } from '@/lib/longForm/notes';
import {
  manuscriptLabel,
  nextHeadingNumber,
  type ManuscriptExportOptions,
  type SectionNumberState,
} from '@/lib/export/manuscript';

pdfMake.addVirtualFileSystem(pdfFonts);

const COLORS = {
  text: '#24221F',
  muted: '#77736D',
  accent: '#A8602D',
  border: '#CBC6BE',
  surface: '#F6F3EE',
  highlight: '#FFF0A8',
};

function safeLink(value: unknown): string | undefined {
  const href = String(value ?? '').trim();
  return /^(https?:|mailto:)/i.test(href) ? href : undefined;
}

function textOf(node: DocNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'math' || node.type === 'mathBlock')
    return String(node.attrs?.latex ?? '');
  return (node.content ?? []).map(textOf).join('');
}

function printableSvg(svg: string): string {
  if (!/<svg\b/i.test(svg)) return svg;
  const hasWidth = /<svg\b[^>]*\bwidth\s*=/i.test(svg);
  const hasHeight = /<svg\b[^>]*\bheight\s*=/i.test(svg);
  const hasViewBox = /<svg\b[^>]*\bviewBox\s*=/i.test(svg);
  const attributes = [
    hasWidth ? '' : ' width="620"',
    hasHeight ? '' : ' height="360"',
    hasViewBox ? '' : ' viewBox="0 0 620 360"',
  ].join('');
  return svg.replace(/<svg\b/i, `<svg${attributes}`);
}

interface PdfBuildContext {
  references: ReadonlyMap<DocNode, DocumentNoteReference>;
  manuscript?: ManuscriptExportOptions;
  numbering?: SectionNumberState;
  includeToc: boolean;
  language?: string;
}

function inline(node: DocNode, context?: PdfBuildContext): ContentText[] {
  if (node.type === 'wikiLink') {
    return [
      {
        text: String(node.attrs?.label || node.attrs?.title || ''),
        color: COLORS.accent,
      },
    ];
  }
  if (node.type === 'taskRef') {
    return [{ text: `☐ ${String(node.attrs?.label ?? '')}`, color: COLORS.accent }];
  }
  if (node.type === 'footnote') {
    const reference = context?.references.get(node);
    return reference
      ? [{ text: String(reference.number), sup: true, color: COLORS.accent }]
      : [];
  }
  if (node.type === 'math') {
    return [
      {
        text: String(node.attrs?.latex ?? ''),
        font: 'Roboto',
        italics: true,
      },
    ];
  }
  if (node.type !== 'text')
    return (node.content ?? []).flatMap((child) => inline(child, context));

  const marks = node.marks ?? [];
  const decorations: Array<'lineThrough' | 'underline'> = [];
  if (marks.some((mark) => mark.type === 'strike')) decorations.push('lineThrough');
  if (marks.some((mark) => mark.type === 'underline')) decorations.push('underline');
  const result: ContentText = {
    text: node.text ?? '',
    bold: marks.some((mark) => mark.type === 'bold'),
    italics: marks.some((mark) => mark.type === 'italic'),
    background: marks.some((mark) => mark.type === 'highlight')
      ? COLORS.highlight
      : undefined,
    font: marks.some((mark) => mark.type === 'code') ? 'Roboto' : undefined,
    decoration: decorations.length ? decorations : undefined,
  };
  const href = safeLink(marks.find((mark) => mark.type === 'link')?.attrs?.href);
  if (href) {
    result.link = href;
    result.color = '#2768AD';
    result.decoration = [...decorations, 'underline'];
  }
  return [result];
}

function paragraphContent(node: DocNode, context?: PdfBuildContext): Content {
  return {
    text: (node.content ?? []).flatMap((child) => inline(child, context)),
    margin: [0, 0, 0, 7],
  };
}

function listItem(node: DocNode, context?: PdfBuildContext): Content {
  const content = blocks(node.content ?? [], new Map(), context);
  return content.length === 1 ? content[0]! : { stack: content };
}

function callout(node: DocNode, context?: PdfBuildContext): Content {
  const kind = String(node.attrs?.kind ?? 'info');
  const palette =
    kind === 'warn'
      ? { accent: '#A45B25', fill: '#FFF4E8' }
      : kind === 'important'
        ? { accent: '#9D4D67', fill: '#FAEFF3' }
        : { accent: COLORS.accent, fill: '#F8F0E9' };
  const label = kind === 'warn' ? 'WARNING' : kind.toUpperCase();
  const cell = {
    stack: [
      {
        text: label,
        bold: true,
        fontSize: 8,
        color: palette.accent,
        characterSpacing: 0.7,
        margin: [0, 0, 0, 5],
      },
      ...blocks(node.content ?? [], new Map(), context),
    ],
    fillColor: palette.fill,
    border: [true, false, false, false] as [boolean, boolean, boolean, boolean],
    borderColor: [palette.accent, palette.accent, palette.accent, palette.accent] as [
      string,
      string,
      string,
      string,
    ],
  } as TableCell;
  return {
    table: { widths: ['*'], body: [[cell]], dontBreakRows: true },
    layout: {
      paddingLeft: () => 11,
      paddingRight: () => 11,
      paddingTop: () => 9,
      paddingBottom: () => 4,
      vLineWidth: (index: number) => (index === 0 ? 3 : 0),
      hLineWidth: () => 0,
    },
    margin: [0, 5, 0, 11],
  };
}

function blocks(
  nodes: DocNode[],
  assetUrls: ReadonlyMap<string, string> = new Map(),
  context?: PdfBuildContext,
): Content[] {
  const result: Content[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph':
        result.push(paragraphContent(node, context));
        break;
      case 'heading': {
        const level = Math.min(3, Math.max(1, Number(node.attrs?.level ?? 1)));
        const number =
          context?.manuscript?.enabled &&
          context.manuscript.numberSections &&
          context.numbering
            ? `${nextHeadingNumber(context.numbering, level)} `
            : '';
        result.push({
          text: [
            ...(number ? [{ text: number, bold: true } as ContentText] : []),
            ...(node.content ?? []).flatMap((child) => inline(child, context)),
          ],
          style: `heading${Math.min(3, level + (context?.manuscript?.enabled ? 1 : 0))}`,
          tocItem: context?.manuscript?.enabled && context.includeToc,
          outline: context?.manuscript?.enabled,
        } as Content);
        break;
      }
      case 'bulletList':
        result.push({
          ul: (node.content ?? []).map((item) => listItem(item, context)),
          margin: [13, 0, 0, 8],
          markerColor: COLORS.accent,
        });
        break;
      case 'orderedList':
        result.push({
          ol: (node.content ?? []).map((item) => listItem(item, context)),
          start: Number(node.attrs?.start ?? 1),
          margin: [13, 0, 0, 8],
          markerColor: COLORS.accent,
        });
        break;
      case 'taskList':
        result.push({
          ul: (node.content ?? []).map((item) => ({
            text: [
              { text: item.attrs?.checked ? '☑  ' : '☐  ', color: COLORS.accent },
              ...inline(item, context),
            ],
          })),
          type: 'none',
          margin: [13, 0, 0, 8],
        });
        break;
      case 'callout':
        result.push(callout(node, context));
        break;
      case 'blockquote':
        result.push({
          table: {
            widths: ['*'],
            body: [
              [
                {
                  stack: blocks(node.content ?? [], assetUrls, context),
                  border: [true, false, false, false],
                  borderColor: ['#AAA59D', '#AAA59D', '#AAA59D', '#AAA59D'],
                  color: '#57534E',
                } as TableCell,
              ],
            ],
          },
          layout: {
            paddingLeft: () => 10,
            paddingRight: () => 0,
            paddingTop: () => 3,
            paddingBottom: () => 0,
            vLineWidth: (index: number) => (index === 0 ? 2 : 0),
            hLineWidth: () => 0,
          },
          margin: [0, 4, 0, 9],
        });
        break;
      case 'toggle':
        result.push({
          stack: [
            {
              text: String(node.attrs?.summary ?? 'Details'),
              bold: true,
              color: COLORS.accent,
              margin: [0, 0, 0, 4],
            },
            ...blocks(node.content ?? [], assetUrls, context),
          ],
          margin: [10, 5, 0, 8],
        });
        break;
      case 'codeBlock':
        result.push({
          text: textOf(node),
          font: 'Roboto',
          fontSize: 9,
          preserveLeadingSpaces: true,
          background: COLORS.surface,
          margin: [8, 7, 8, 11],
        });
        break;
      case 'mathBlock':
        result.push({
          text: String(node.attrs?.latex ?? ''),
          alignment: 'center',
          italics: true,
          margin: [0, 6, 0, 12],
        });
        break;
      case 'table': {
        const rows = node.content ?? [];
        const columnCount = Math.max(1, ...rows.map((row) => row.content?.length ?? 0));
        if (
          context?.manuscript?.enabled &&
          context.manuscript.numberFigures &&
          context.numbering
        ) {
          context.numbering.table += 1;
          result.push({
            text: `${manuscriptLabel('table', context.language)} ${context.numbering.table}`,
            style: 'caption',
            alignment: 'left',
          });
        }
        result.push({
          table: {
            headerRows: rows[0]?.content?.some((cell) => cell.type === 'tableHeader')
              ? 1
              : 0,
            widths: Array.from({ length: columnCount }, () => '*'),
            body: rows.map((row) =>
              (row.content ?? []).map(
                (cell) =>
                  ({
                    stack: blocks(cell.content ?? [], assetUrls, context),
                    bold: cell.type === 'tableHeader',
                    fillColor: cell.type === 'tableHeader' ? COLORS.surface : undefined,
                  }) as TableCell,
              ),
            ),
          },
          layout: {
            hLineColor: () => COLORS.border,
            vLineColor: () => COLORS.border,
            hLineWidth: () => 0.6,
            vLineWidth: () => 0.6,
            paddingLeft: () => 7,
            paddingRight: () => 7,
            paddingTop: () => 5,
            paddingBottom: () => 5,
          },
          margin: [0, 5, 0, 11],
        });
        break;
      }
      case 'image': {
        const source = assetUrls.get(String(node.attrs?.assetId ?? ''));
        if (source) {
          result.push({
            image: source,
            fit: [470, 350],
            alignment: 'center',
            margin: [0, 5, 0, 4],
          });
          if (node.attrs?.caption || context?.manuscript?.numberFigures) {
            if (context?.manuscript?.numberFigures && context.numbering) {
              context.numbering.figure += 1;
            }
            const prefix =
              context?.manuscript?.numberFigures && context.numbering
                ? `${manuscriptLabel('figure', context.language)} ${context.numbering.figure}`
                : '';
            const caption = String(node.attrs?.caption ?? '');
            result.push({
              text: [prefix, caption].filter(Boolean).join('. '),
              style: 'caption',
            });
          }
        } else {
          result.push({ text: `[${String(node.attrs?.caption ?? 'Image')}]` });
        }
        break;
      }
      case 'drawing':
      case 'mindMap':
        if (typeof node.attrs?.svg === 'string' && node.attrs.svg) {
          result.push({
            svg: printableSvg(node.attrs.svg),
            fit: [470, 330],
            alignment: 'center',
            margin: [0, 5, 0, 4],
          });
          if (node.attrs?.title || context?.manuscript?.numberFigures) {
            if (context?.manuscript?.numberFigures && context.numbering) {
              context.numbering.figure += 1;
            }
            const prefix =
              context?.manuscript?.numberFigures && context.numbering
                ? `${manuscriptLabel('figure', context.language)} ${context.numbering.figure}`
                : '';
            result.push({
              text: [prefix, String(node.attrs?.title ?? '')].filter(Boolean).join('. '),
              style: 'caption',
            });
          }
        }
        break;
      case 'horizontalRule':
        result.push({
          canvas: [
            {
              type: 'line',
              x1: 0,
              y1: 0,
              x2: 487,
              y2: 0,
              lineWidth: 0.7,
              lineColor: COLORS.border,
            },
          ],
          margin: [0, 8, 0, 12],
        });
        break;
      default:
        if (textOf(node)) result.push({ text: textOf(node), margin: [0, 0, 0, 7] });
    }
  }
  return result;
}

const styles: Record<string, Style> = {
  title: {
    fontSize: 25,
    bold: true,
    lineHeight: 1.12,
    color: COLORS.text,
    margin: [0, 0, 0, 8],
  },
  metadata: {
    fontSize: 8.5,
    color: COLORS.muted,
    margin: [0, 0, 0, 17],
  },
  heading1: {
    fontSize: 19,
    bold: true,
    color: COLORS.text,
    margin: [0, 14, 0, 7],
  },
  heading2: {
    fontSize: 15,
    bold: true,
    color: COLORS.text,
    margin: [0, 12, 0, 6],
  },
  heading3: {
    fontSize: 12.5,
    bold: true,
    color: COLORS.accent,
    margin: [0, 10, 0, 5],
  },
  caption: {
    fontSize: 8.5,
    color: COLORS.muted,
    alignment: 'center',
    margin: [0, 0, 0, 9],
  },
};

export interface PdfMetadata {
  course?: string;
  updated?: string;
}

export interface PdfExportOptions {
  includeToc?: boolean;
  language?: string;
  manuscript?: ManuscriptExportOptions;
}

export function pdfDocumentDefinition(
  notes: Note[],
  assetUrls: ReadonlyMap<string, string>,
  metadata: ReadonlyMap<string, PdfMetadata> = new Map(),
  options: PdfExportOptions = {},
): TDocumentDefinitions {
  const content: Content[] = [];
  const manuscript = options.manuscript?.enabled ? options.manuscript : undefined;
  const title = manuscript?.title.trim() || notes[0]?.title || 'Untitled manuscript';
  let manuscriptFigure = 0;
  let manuscriptTable = 0;

  let footnoteNumber = 0;
  let endnoteNumber = 0;
  const referencesByNote = new Map(
    notes.map((note) => [
      note.id,
      documentNoteReferences(note.doc).map((reference) => ({
        ...reference,
        number: reference.kind === 'endnote' ? ++endnoteNumber : ++footnoteNumber,
        id: `${reference.kind === 'endnote' ? 'en' : 'fn'}-${
          reference.kind === 'endnote' ? endnoteNumber : footnoteNumber
        }`,
      })),
    ]),
  );

  if (manuscript) {
    content.push(
      {
        text: title,
        style: 'title',
        alignment: 'center',
        margin: [0, 180, 0, 12],
      },
      ...(manuscript.subtitle
        ? [
            {
              text: manuscript.subtitle,
              fontSize: 15,
              alignment: 'center' as const,
              color: COLORS.muted,
              margin: [0, 0, 0, 24] as [number, number, number, number],
            },
          ]
        : []),
      {
        text: manuscript.author || ' ',
        alignment: 'center',
        margin: [0, 30, 0, 0],
        pageBreak: 'after',
      },
    );
  }

  if (options.includeToc && (Boolean(manuscript) || notes.length > 1)) {
    content.push({
      toc: {
        title: {
          text: manuscriptLabel('contents', options.language),
          style: 'title',
        },
        textStyle: { color: COLORS.text },
        numberStyle: { color: COLORS.muted },
        outlines: true,
      },
      margin: [0, 0, 0, 12],
      pageBreak: manuscript ? 'after' : undefined,
    });
  }
  const manuscriptEndnotes: Array<{ reference: DocumentNoteReference; chapter: number }> =
    [];
  notes.forEach((note, index) => {
    const details = metadata.get(note.id);
    const detailLine = [details?.course, details?.updated].filter(Boolean).join(' · ');
    const chapterNumber = index + 1;
    const chapterTitle = `${
      manuscript?.numberSections ? `${chapterNumber} ` : ''
    }${note.title || 'Untitled note'}`;
    content.push({
      text: manuscript ? chapterTitle : note.title || 'Untitled note',
      style: manuscript ? 'heading1' : 'title',
      pageBreak:
        index > 0 || (!manuscript && options.includeToc && notes.length > 1)
          ? 'before'
          : undefined,
      tocItem: options.includeToc && (Boolean(manuscript) || notes.length > 1),
      outline: true,
      outlineText: chapterTitle,
    });
    if (detailLine && !manuscript) content.push({ text: detailLine, style: 'metadata' });
    const references = referencesByNote.get(note.id) ?? [];
    const numbering = manuscript
      ? {
          chapter: chapterNumber,
          headings: [],
          figure: manuscriptFigure,
          table: manuscriptTable,
        }
      : undefined;
    const context: PdfBuildContext = {
      references: new Map(references.map((reference) => [reference.node, reference])),
      manuscript,
      numbering,
      includeToc: Boolean(options.includeToc),
      language: options.language,
    };
    content.push(...blocks(note.doc.content, assetUrls, context));
    manuscriptFigure = numbering?.figure ?? manuscriptFigure;
    manuscriptTable = numbering?.table ?? manuscriptTable;
    const footnotes = references.filter((reference) => reference.kind === 'footnote');
    if (footnotes.length) {
      content.push(
        {
          text: manuscriptLabel('footnotes', options.language),
          style: 'heading3',
        },
        {
          ol: footnotes.map((reference) => ({ text: reference.note })),
          start: footnotes[0]?.number,
          fontSize: 8.5,
          color: COLORS.muted,
        },
      );
    }
    for (const reference of references) {
      if (reference.kind === 'endnote') {
        manuscriptEndnotes.push({ reference, chapter: chapterNumber });
      }
    }
  });
  if (manuscriptEndnotes.length) {
    content.push(
      {
        text: manuscriptLabel('endnotes', options.language),
        style: 'heading1',
        pageBreak: 'before',
        tocItem: Boolean(options.includeToc),
        outline: true,
      },
      {
        ol: manuscriptEndnotes.map(({ reference, chapter }) => ({
          text: `${manuscript && notes.length > 1 ? `[${chapter}] ` : ''}${reference.note}`,
        })),
        fontSize: 9,
      },
    );
  }
  return {
    pageSize: 'A4',
    pageMargins: [54, 48, 54, 54],
    content,
    defaultStyle: {
      font: 'Roboto',
      fontSize: 10.5,
      lineHeight: 1.42,
      color: COLORS.text,
    },
    styles,
    info: {
      title: manuscript ? title : notes.length === 1 ? notes[0]?.title : 'NotaBene notes',
      author: manuscript?.author || undefined,
      creator: 'NotaBene',
    },
    header: manuscript
      ? (currentPage) => ({
          text: currentPage === 1 ? '' : manuscript.runningHead || title,
          alignment: 'center',
          color: COLORS.muted,
          fontSize: 8,
          margin: [54, 20, 54, 0],
        })
      : undefined,
    footer: (currentPage, pageCount) => ({
      text: manuscript && currentPage === 1 ? '' : `${currentPage} / ${pageCount}`,
      alignment: 'center',
      color: COLORS.muted,
      fontSize: 8,
      margin: [0, 16, 0, 0],
    }),
  };
}

export function notesToPdf(
  notes: Note[],
  assetUrls: ReadonlyMap<string, string>,
  metadata: ReadonlyMap<string, PdfMetadata> = new Map(),
  options: PdfExportOptions = {},
): Promise<Blob> {
  return pdfMake
    .createPdf(pdfDocumentDefinition(notes, assetUrls, metadata, options))
    .getBlob();
}

/**
 * One mind map, on one page of its own.
 *
 * The page is cut to the map rather than the map squeezed onto A4. A radial
 * tree is typically twice as wide as it is tall, and letterboxing one into
 * portrait A4 costs about half the legible size for no gain — this is a picture
 * to be looked at, not a document to be filed alongside others. The dimensions
 * are the SVG's own, so the print is 1:1 with what the viewer shows, clamped
 * only to keep an enormous map from becoming a page no printer will accept.
 */
export function mindMapToPdf(svg: string, title: string): Promise<Blob> {
  const { width, height } = svgSize(svg);
  const scale = Math.min(1, 1400 / Math.max(width, height));
  const margin = 28;
  const page = {
    width: Math.round(width * scale) + margin * 2,
    height: Math.round(height * scale) + margin * 2 + (title ? 26 : 0),
  };

  return pdfMake
    .createPdf({
      pageSize: page,
      pageMargins: [margin, margin, margin, margin],
      content: [
        ...(title
          ? [
              {
                text: title,
                fontSize: 12,
                bold: true,
                color: COLORS.text,
                margin: [0, 0, 0, 8] as [number, number, number, number],
              },
            ]
          : []),
        {
          svg: printableSvg(svg),
          fit: [page.width - margin * 2, page.height - margin * 2 - (title ? 26 : 0)] as [
            number,
            number,
          ],
          alignment: 'center' as const,
        },
      ],
      defaultStyle: { font: 'Roboto' },
      info: { title: title || 'Mind map', creator: 'NotaBene' },
    })
    .getBlob();
}
