/**
 * The core's exports against the webview's, file for file. The TypeScript is
 * the golden reference until the native path replaces it.
 */
import { describe, expect, it } from 'vitest';
import { htmlExportFiles, markdownExportFiles } from '@/lib/commands/exportCommands';
import { renderMathMarkup } from '@/lib/export/render';
import { deckToAnkiTsv, ankiFileName } from '@/lib/export/anki';
import { notesToDocx } from '@/lib/export/docx';
import { DEFAULT_MANUSCRIPT_OPTIONS } from '@/lib/export/manuscript';
import { unzipSync } from 'fflate';
import {
  createNote,
  NoteDocSchema,
  type Course,
  type Note,
  type Tag,
} from '@/lib/schema';
import { coreAnkiFileName, coreDeckToAnkiTsv, coreExportFiles } from '.';
import { realDocuments, SHAPED_DOCUMENTS } from './fixtures/documents';

const COURSES = [
  { id: 'c1', name: 'Électricité & Magnétisme' },
  { id: 'c2', name: '!!!' },
] as Course[];
const TAGS = [
  { id: 't1', namespace: null, name: 'exam', color: 'blue' },
  { id: 't2', namespace: 'type', name: 'summary', color: 'red' },
  { id: 't3', namespace: '', name: 'odd "quote"', color: 'red' },
] as Tag[];

const PNG = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

function fixtureNotes(): Note[] {
  const docs = [...SHAPED_DOCUMENTS, ...realDocuments()]
    .map((doc) => NoteDocSchema.safeParse(doc))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data!);
  const titles = ['Cours 4 — Thermo', '', 'Same', 'Same', 'Ⅳ ﬁnal', '$& cost'];
  const drawing = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Before' }] },
      {
        type: 'drawing',
        attrs: {
          title: 'A $& cost',
          svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
          z: 1,
        },
      },
      {
        type: 'mindMap',
        attrs: { svg: '<svg/>', data: { label: 'root', children: [] } },
      },
      { type: 'image', attrs: { assetId: 'abc123', caption: 'A' } },
      { type: 'image', attrs: { assetId: 'missing9', caption: 'B' } },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'see asset:abc123 and asset:' }],
      },
    ],
  };
  return [...docs, NoteDocSchema.parse(drawing)].map((doc, index) =>
    createNote({
      id: `n${index}`,
      title: titles[index % titles.length],
      doc,
      courseId: index % 3 === 0 ? 'c1' : index % 3 === 1 ? 'c2' : null,
      tagIds: index % 2 ? ['t2', 't1'] : ['t3'],
      createdAt: '2026-09-01T08:00:00.000Z',
      updatedAt: '2026-09-02T08:00:00.000Z',
    }),
  );
}

async function webviewFiles(notes: Note[], layout: 'combined' | 'separate') {
  const assets = new Map([['abc123', PNG]]);
  const files = markdownExportFiles(notes, COURSES, TAGS, assets, layout);
  return Promise.all(
    [...files].map(async ([path, blob]) =>
      blob === PNG ? `${path} <asset abc123>` : `${path}\n${await blob.text()}`,
    ),
  );
}

function coreFiles(notes: Note[], layout: 'combined' | 'separate') {
  const { files } = coreExportFiles(
    { options: { format: 'markdown', layout }, notes, courses: COURSES, tags: TAGS },
    { abc123: { mime: 'image/png' } },
  );
  return files.map((file) =>
    'assetId' in file
      ? `${file.path} <asset ${file.assetId}>`
      : `${file.path}\n${new TextDecoder().decode(file.bytes)}`,
  );
}

const LINKS = [
  'https://example.com/a?b=c#d',
  'https://example.com/#',
  'https://example.com/p#a#b "é"',
  `https://example.com/#${'x'.repeat(256)}`,
  '  https://example.com',
  'HTTPS:example.com',
  'mailto:',
  'mailto:someone@example.org',
  'http://',
  'https:',
  'https://exa mple.com',
  'https://[::1]/',
  'https://例え.jp/パス',
  '#anchor',
  'notabene-pdf:attachment-1?page=7',
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  'data:text/html,<b>x</b>',
  'file:///etc/passwd',
  'ftp://example.com',
  '   ',
  'relative/path',
  'http://a"onmouseover="x',
];

/** A note with everything Word writes differently: notes, tables, callouts
 * holding headings and tables, lists, links in headings. */
function wordNote(): Note {
  const t = (text: string, marks?: unknown[]) =>
    marks ? { type: 'text', text, marks } : { type: 'text', text };
  const p = (...content: unknown[]) => ({ type: 'paragraph', content });
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [
          t('Tab\there\nnl '),
          t('linked', [{ type: 'link', attrs: { href: 'https://example.com/?a=1&b' } }]),
          { type: 'footnote', attrs: { note: 'First <note>' } },
          { type: 'math', attrs: { latex: 'a<b' } },
        ],
      },
      { type: 'heading', attrs: { level: 4 }, content: [t('  ')] },
      p(
        t('a', [{ type: 'italic' }]),
        { type: 'footnote', attrs: { kind: 'endnote', note: 'End' } },
        { type: 'footnote', attrs: {} },
        t("b\u0001'q'", [{ type: 'code' }, { type: 'highlight' }, { type: 'underline' }]),
        t('m', [{ type: 'link', attrs: { href: 'MAILTO:a@b' } }, { type: 'strike' }]),
      ),
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [1, 2, 3].map((n) => ({
              type: 'tableHeader',
              content: [p(t(`h${n}`))],
            })),
          },
          { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('c'))] }] },
          { type: 'tableRow', content: [] },
        ],
      },
      { type: 'table', content: [] },
      {
        type: 'callout',
        attrs: { kind: 'warn' },
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [t('Inside')] },
          {
            type: 'table',
            content: [
              { type: 'tableRow', content: [{ type: 'tableCell', content: [] }] },
            ],
          },
          { type: 'image', attrs: { assetId: 'abc123', width: 9999, height: 'x' } },
          { type: 'callout', attrs: { kind: 'important' }, content: [p(t('deep'))] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              p(t('outer')),
              {
                type: 'bulletList',
                content: [{ type: 'listItem', content: [p(t('inner'))] }],
              },
            ],
          },
        ],
      },
      {
        type: 'orderedList',
        content: [
          { type: 'listItem', content: [p(t('o1'))] },
          { type: 'listItem', content: [p(t('o2'))] },
        ],
      },
      { type: 'blockquote', content: [p(t('q1')), p(t('q2'))] },
      { type: 'toggle', attrs: { summary: 'More' }, content: [p(t('hidden'))] },
      { type: 'horizontalRule' },
      { type: 'image', attrs: { assetId: 'gif1', width: 40, height: 20, title: 'T' } },
      { type: 'image', attrs: { assetId: 'abc123', caption: '', title: 'not used' } },
      { type: 'mystery', content: [t('kept text')] },
      { type: 'mystery', content: [] },
      { type: 'footnote', attrs: { kind: 'endnote', note: 'block level' } },
      p(),
    ],
  };
  return createNote({ id: 'w1', title: 'Word', doc: NoteDocSchema.parse(doc) });
}

/** A Word document's parts, with what `docx` numbered from counters the
 * whole webview shares (drawings, bookmarks) or at random (link ids)
 * renumbered by first appearance, and relationship ids by their targets. */
function docxParts(bytes: Uint8Array): Record<string, string> {
  const files = unzipSync(bytes);
  const text = (name: string) => new TextDecoder().decode(files[name]);
  const targets = new Map<string, string>();
  const rels = text('word/_rels/document.xml.rels').replace(
    /<Relationship Id="([^"]+)"([^>]*?)Target="([^"]*)"/g,
    (_all, id: string, rest: string, target: string) => {
      targets.set(id, target);
      return `<Relationship${rest}Target="${target}"`;
    },
  );
  const renumber = (xml: string, pattern: RegExp, seen = new Map<string, number>()) =>
    xml.replace(pattern, (_all, before: string, id: string, after: string) => {
      if (!seen.has(id)) seen.set(id, seen.size + 1);
      return `${before}${seen.get(id)}${after}`;
    });
  const out: Record<string, string> = {};
  for (const name of Object.keys(files).sort()) {
    if (name.startsWith('word/media/')) {
      out[name] = Array.from(files[name]!).join(',');
      continue;
    }
    let xml = name === 'word/_rels/document.xml.rels' ? rels : text(name);
    if (name === 'word/document.xml') {
      xml = xml.replace(
        /(r:(?:id|embed)=")([^"]+)(")/g,
        (_all, a, id: string, c) => `${a}${targets.get(id)}${c}`,
      );
      xml = renumber(xml, /(<wp:docPr id=")(\d+)(")/g);
      const bookmarks = new Map<string, number>();
      xml = renumber(xml, /(_Toc)(\d+)()/g, bookmarks);
      xml = renumber(
        xml,
        /(<w:bookmark(?:Start w:name="_Toc\d+"|End) w:id=")(\d+)(")/g,
        bookmarks,
      );
    }
    if (name === 'docProps/core.xml')
      xml = xml.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'NOW');
    out[name] = xml;
  }
  return out;
}

function hostileNote(): Note {
  const doc = {
    type: 'doc',
    content: [
      ...LINKS.map((href) => ({
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: `<${href}>`,
            marks: [{ type: 'link', attrs: { href } }, { type: 'bold' }],
          },
        ],
      })),
      ...[null, 0, 7, 2.5, 'abc', '3', undefined].map((level) => ({
        type: 'heading',
        attrs: level === undefined ? {} : { level },
        content: [{ type: 'text', text: 'H' }],
      })),
      ...[null, '3', 'x', 0, 12].map((start) => ({
        type: 'orderedList',
        attrs: { start },
        content: [{ type: 'listItem', content: [{ type: 'paragraph' }] }],
      })),
      { type: 'image', attrs: { assetId: 'abc123', alt: null, caption: 'Cap "q"' } },
      { type: 'image', attrs: { assetId: 'abc123', caption: 'only caption' } },
      { type: 'image', attrs: { assetId: 'abc123', alt: '', caption: null } },
      { type: 'image', attrs: { assetId: 'nope', caption: null } },
      { type: 'mathBlock', attrs: { latex: '\\frac{' } },
      { type: 'mathBlock', attrs: {} },
      {
        type: 'paragraph',
        content: [
          { type: 'math', attrs: { latex: 'e^{i\\pi}+1=0' } },
          { type: 'math', attrs: { latex: '\\badcommand' } },
        ],
      },
      { type: 'callout', attrs: { kind: null }, content: [{ type: 'paragraph' }] },
      { type: 'toggle', attrs: {}, content: [] },
      {
        type: 'codeBlock',
        attrs: { language: '"><script>' },
        content: [{ type: 'text', text: '</code><script>' }],
      },
      {
        type: 'taskList',
        content: [
          {
            type: 'taskItem',
            attrs: { checked: 'yes' },
            content: [{ type: 'paragraph' }],
          },
          { type: 'taskItem', attrs: { checked: 0 }, content: [] },
        ],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'wikiLink', attrs: { title: 'T', label: '' } },
          { type: 'wikiLink', attrs: { title: '<T>', label: 'L' } },
          { type: 'taskRef', attrs: { taskId: 't' } },
        ],
      },
      { type: 'drawing', attrs: { svg: '<svg onload="x">é ✓ 😀</svg>', title: null } },
      { type: 'mindMap', attrs: { svg: '' } },
    ],
  };
  return createNote({
    id: 'h"1',
    title: 'Hostile <title>',
    doc: NoteDocSchema.parse(doc),
  });
}

describe('the core export', () => {
  it('writes the same Markdown package, both layouts', async () => {
    const notes = fixtureNotes();
    expect(notes.length).toBeGreaterThan(10);
    for (const layout of ['combined', 'separate'] as const) {
      expect(coreFiles(notes, layout)).toEqual(await webviewFiles(notes, layout));
      const one = notes.slice(-1);
      expect(coreFiles(one, layout)).toEqual(await webviewFiles(one, layout));
    }
  });

  it('names the package as the save panel suggests it', () => {
    const note = createNote({ ...fixtureNotes().at(-1)!, title: '$& cost' });
    const request = (notes: Note[]) =>
      coreExportFiles(
        {
          options: { format: 'markdown', layout: 'combined' },
          notes,
          courses: [],
          tags: [],
        },
        {},
      ).name;
    expect(request([note!])).toBe('cost.zip');
    expect(
      request([
        createNote({
          id: 'x',
          title: 'Plain',
          doc: NoteDocSchema.parse({ type: 'doc', content: [] }),
        }),
      ]),
    ).toBe('plain.md');
  });

  it('writes the same HTML, both layouts and both languages', async () => {
    const notes = [...fixtureNotes(), hostileNote()];
    const blobs = new Map([['abc123', PNG]]);
    const bytes = new Uint8Array(await PNG.arrayBuffer());
    const math = renderMathMarkup(notes.map((note) => note.doc));
    for (const language of [undefined, 'fr', 'en-GB']) {
      for (const layout of ['combined', 'separate'] as const) {
        for (const selection of [notes, notes.slice(-1)]) {
          const expected = await Promise.all(
            [
              ...(await htmlExportFiles(
                selection,
                COURSES,
                blobs,
                layout,
                true,
                language,
              )),
            ].map(async ([path, blob]) => `${path}\n${await blob.text()}`),
          );
          const { files } = coreExportFiles(
            {
              options: { format: 'html', layout, includeToc: true, language, math },
              notes: selection,
              courses: COURSES,
              tags: TAGS,
            },
            { abc123: { mime: 'image/png', bytes } },
          );
          const actual = files.map((file) =>
            'bytes' in file
              ? `${file.path}\n${new TextDecoder().decode(file.bytes)}`
              : file.path,
          );
          expect(actual).toEqual(expected);
        }
      }
    }
  });

  it('writes the same Word documents', async () => {
    const notes = [...fixtureNotes(), hostileNote(), wordNote()];
    const png = new Uint8Array(await PNG.arrayBuffer());
    const gif = new Uint8Array([71, 73, 70, 56]);
    const data = new Map([
      ['abc123', { bytes: png, mime: 'image/png' }],
      ['gif1', { bytes: gif, mime: 'image/gif' }],
    ]);
    const manuscript = {
      ...DEFAULT_MANUSCRIPT_OPTIONS,
      enabled: true,
      title: '  Thesis  ',
      subtitle: 'Sub',
      author: 'Me',
    };
    const cases = [
      { includeToc: false, language: undefined, manuscript: undefined },
      { includeToc: true, language: 'fr', manuscript: undefined },
      { includeToc: true, language: 'en', manuscript },
      {
        includeToc: false,
        language: 'fr',
        manuscript: { ...manuscript, numberSections: false, runningHead: 'RH' },
      },
      {
        includeToc: true,
        language: undefined,
        manuscript: { ...manuscript, numberFigures: false, title: '' },
      },
    ];
    for (const options of cases) {
      for (const selection of [notes, notes.slice(-1), [notes[1]!]]) {
        const expected = docxParts(
          new Uint8Array(
            await (await notesToDocx(selection, data, options)).arrayBuffer(),
          ),
        );
        const { files } = coreExportFiles(
          {
            options: {
              format: 'docx',
              layout: 'combined',
              ...options,
              now: new Date().toISOString(),
            },
            notes: selection,
            courses: COURSES,
            tags: TAGS,
          },
          {
            abc123: { mime: 'image/png', bytes: png },
            gif1: { mime: 'image/gif', bytes: gif },
          },
        );
        expect(files).toHaveLength(1);
        const actual = docxParts((files[0] as { bytes: Uint8Array }).bytes);
        expect(Object.keys(actual)).toEqual(Object.keys(expected));
        for (const name of Object.keys(expected))
          expect(actual[name], name).toBe(expected[name]);
      }
    }
  });

  it('writes the same Anki text', () => {
    const deck = {
      title: 'Lecture 3 :: \tLimits',
      cards: [
        {
          id: 'a',
          kind: 'cloze',
          front: '{{c1::ε}} > 0',
          back: '',
          tags: ['real analysis'],
        },
        {
          id: 'b',
          kind: 'basic',
          front: 'List<T>\r\nline',
          back: 'a\tb & c',
          hint: 'think',
          tags: [],
        },
        { id: 'c', kind: 'basic', front: 'x', back: 'y', hint: '', tags: ['  '] },
      ],
    } as Parameters<typeof deckToAnkiTsv>[0];
    for (const options of [
      {},
      { deckPrefix: 'Analysis::I' },
      { extraTags: ['a b', ''] },
    ]) {
      expect(coreDeckToAnkiTsv(deck, options)).toBe(deckToAnkiTsv(deck, options));
    }
    expect(coreAnkiFileName(deck)).toBe(ankiFileName(deck));
    expect(coreAnkiFileName({ ...deck, title: '***' })).toBe(
      ankiFileName({ ...deck, title: '***' }),
    );
  });
});
