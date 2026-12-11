/**
 * The core's import rules against the TypeScript they replaced (plan §7
 * item 2).
 *
 * The note converter, frontmatter, folder reader and planner are hand ports
 * of a dozen regexes and their backtracking. The fixtures in
 * `sources.test.ts` hold the cases someone thought of; this holds the rest:
 * a seeded corpus built from the dialect's own tokens, run through the
 * pre-1.8 TypeScript (`legacy*.ts`, kept verbatim) and the core, and every
 * field compared. A wider sweep:
 * `IMPORT_SEED=<n> IMPORT_CASES=<count> pnpm vitest run src/lib/import/sources/oracle`.
 */
import { describe, expect, it } from 'vitest';
import { createMemoryFolderImportAdapter } from '@/lib/adapters/folderImport/memoryFolderImportAdapter';
import { parseFrontmatter } from '../../frontmatter';
import { createFolderSource } from '../folderSource';
import { convertMarkdownNote, type MarkdownFlavour } from '../markdownNote';
import { planSourceImport, type ExistingPolicy } from '../plan';
import type { SourceAttachment, SourceNote, SourceScan } from '../SourceImporter';
import { createFolderSource as legacyFolderSource } from './legacyFolderSource';
import { parseFrontmatter as legacyFrontmatter } from './legacyFrontmatter';
import { convertMarkdownNote as legacyConvert } from './legacyMarkdownNote';
import { planSourceImport as legacyPlan } from './legacyPlan';

const SEED = Number(process.env.IMPORT_SEED ?? 20261211);
const CASES = Number(process.env.IMPORT_CASES ?? 1500);

/** mulberry32, so a failure reproduces from its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BODY = [
  ' ',
  ' ',
  ' ',
  '\t',
  '\n',
  '\n',
  '\r\n',
  '\r',
  'word',
  'Week 4',
  'é',
  'Ünïcode',
  '😀',
  '![[',
  ']]',
  '[[',
  '|',
  '](',
  '](<',
  '>',
  ')',
  '(',
  '[',
  ']',
  '!',
  '#',
  '"',
  "'",
  '![[img.png]]',
  '![[img.png|300]]',
  '![[img.png|300x200]]',
  '![[img.png|a caption]]',
  '![[Note]]',
  '![[Note#Part|alias]]',
  '![[file.pdf]]',
  '![[sub/pic.JPG]]',
  '![alt](img.png)',
  '![a](<sub/my img.png>)',
  '![b](sub/pic.JPG "t")',
  '![c](../up.png)',
  '![r](http://ex.org/i.png)',
  '![m](mailto:a@b)',
  '![|200](img.png)',
  '![x](img.png#f)',
  '[l](Note.md)',
  '[Note](Note.md)',
  '[l](sub/b%20c.md#x)',
  '[x](#anchor)',
  '[x](https://ex.org)',
  '[a|b](Other.md)',
  '[g](gone.md)',
  '[f](doc.pdf)',
  '[e](%E9.md)',
  '[n](<sp ace.md>)',
  '[[Week 4]]',
  '%20',
  '%',
  '%%',
  '%%hidden%%',
  '#tag',
  '#2024',
  '#a/b-c',
  '#é_t',
  ' #x',
  '^id-1',
  ' ^blk',
  '`',
  '``',
  '`code ![[img.png]]`',
  '> ',
  '> [!note]',
  '> [!warning]- Title',
  '> [!x]+',
  '> [!TIP] Tip ]',
  '>> [!info]',
  '$$',
  '```',
  '~~~',
  '\0',
  ' ',
  '﻿',
  'https://www.ex.org/p',
];

const FRONT = [
  'title: X',
  'title: "Quoted: t"',
  "title: 'it''s'",
  'title:',
  'tags: [a, "b c", exam:Final]',
  'tags:\n  - x\n  - topic:Waves',
  'tags: physics waves, exam',
  'tag: #hash',
  'aliases: Home, Index',
  'alias: [One, Two]',
  'author: Ada Lovelace; Alan & Bob',
  'authors: "[[Grace Hopper]]"',
  'source: https://www.ex.org/a; Book',
  'url: https://a.b/c http://x',
  'url: https://',
  'created: 2026-09-01',
  'date: 12',
  'updated: "March 5, 2024 3:12 PM"',
  'modified: 2026-09-01T10:00',
  'created_at: not a date',
  'map:\n  inner: 1',
  'block: |',
  'k: v # c',
  '# comment',
  'anchor: &a x',
  'flow: [a, [b]]',
  'q: "\\u00e9"',
  'bad key here',
  '  - orphan',
  'x:y',
  'Name With Space: v',
];

const PATHS = [
  'Note.md',
  'note.md',
  'sub/b c.md',
  'sub/Note.md',
  'Deep/er/Note.md',
  'Other.md',
  'Index.md',
  'Week 4.md',
  'Physics/Week 4.md',
  'Maths/Week 4.md',
  'é/Été.md',
  'a.markdown',
  'Drawing.excalidraw.md',
  'img.png',
  'sub/pic.jpg',
  'sub/my img.png',
  'up.png',
  'Physics/img.png',
  'doc.pdf',
  'data.csv',
];

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)]!;
}

function note(next: () => number): string {
  const parts: string[] = [];
  const front = next();
  if (front < 0.6) {
    const lines = Array.from({ length: 1 + Math.floor(next() * 5) }, () =>
      pick(next, FRONT),
    );
    const close = next() < 0.9 ? '---' : next() < 0.5 ? '...' : '';
    parts.push(`---\n${lines.join('\n')}\n${close}\n`);
  }
  if (next() < 0.3) parts.push(`# ${next() < 0.5 ? 'T' : 'Other'}\n`);
  const length = 1 + Math.floor(next() * 40);
  for (let index = 0; index < length; index += 1) parts.push(pick(next, BODY));
  return parts.join('');
}

/** Resolvers that answer some hrefs and refuse others, the same for both. */
function resolvers(salt: number) {
  const cache = new Map<string, SourceAttachment>();
  const hash = (value: string) =>
    [...value].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) >>> 0, salt);
  return {
    resolveAttachment(href: string): SourceAttachment | null {
      if (hash(href) % 3 === 0) return null;
      const key = `found/${href}`;
      const existing = cache.get(key);
      if (existing) return existing;
      const created = { key, name: href, load: async () => new Blob() };
      cache.set(key, created);
      return created;
    },
    resolveNoteLink(href: string): string | null {
      return hash(href) % 2 ? `${href.replace(/\.md$/i, '')}/target.md` : null;
    },
  };
}

function shape(note: SourceNote) {
  return {
    ...note,
    attachments: [...note.attachments].map(([key, attachment]) => [key, attachment.key]),
  };
}

describe('the core against the pre-1.8 TypeScript', () => {
  it('reads frontmatter the same way', () => {
    const next = random(SEED);
    for (let index = 0; index < CASES; index += 1) {
      const text = note(next);
      const expected = legacyFrontmatter(text);
      expect(parseFrontmatter(text), JSON.stringify(text)).toEqual({
        ...expected,
        unsupported: [...expected.unsupported],
      });
    }
  });

  it('converts every flavour of note the same way', () => {
    const next = random(SEED + 1);
    const flavours: MarkdownFlavour[] = ['markdown', 'obsidian', 'notion'];
    for (let index = 0; index < CASES; index += 1) {
      const text = note(next);
      for (const flavour of flavours) {
        const input = {
          path: 'dir/n.md',
          text,
          flavour,
          title: next() < 0.2 ? '' : 'T',
          folders: ['dir'],
          fileDates: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: null },
        };
        const expected = shape(legacyConvert({ ...input, ...resolvers(index) }));
        const actual = shape(convertMarkdownNote({ ...input, ...resolvers(index) }));
        expect(actual, `${flavour}: ${JSON.stringify(text)}`).toEqual(expected);
      }
    }
  });

  it('reads a folder and plans its import the same way', async () => {
    const next = random(SEED + 2);
    for (let index = 0; index < Math.ceil(CASES / 10); index += 1) {
      const files: Record<string, string> = {};
      const count = 1 + Math.floor(next() * 8);
      for (let file = 0; file < count; file += 1) files[pick(next, PATHS)] = note(next);
      const adapter = createMemoryFolderImportAdapter({ '/v': files });
      for (const id of ['obsidian', 'markdownFolder'] as const) {
        const expected = await legacyFolderSource(id, () => adapter).scan('/v');
        const actual = await createFolderSource(id, () => adapter).scan('/v');
        const notes = (scan: SourceScan) =>
          [...scan.notes]
            .sort((a, b) => a.sourceKey.localeCompare(b.sourceKey))
            .map(shape);
        const label = `${id}: ${JSON.stringify(files)}`;
        expect(notes(actual), label).toEqual(notes(expected));
        expect(actual.skipped, label).toEqual(expect.arrayContaining(expected.skipped));
        expect(actual.skipped.length, label).toBe(expected.skipped.length);
        expect(actual.warnings, label).toEqual(expected.warnings);

        const existing = pick(next, ['update', 'skip', 'duplicate'] as ExistingPolicy[]);
        const imported = expected.notes
          .filter(() => next() < 0.4)
          .map((source, position) => ({
            id: `old-${position}`,
            importKey: `${id}:${source.sourceKey}`,
            title: next() < 0.5 ? source.title : 'Week 4',
            plainText: next() < 0.5 ? '' : source.markdown,
            updatedAt: '2026-09-0' + (1 + Math.floor(next() * 3)) + 'T00:00:00.000Z',
            importedAt: next() < 0.8 ? '2026-09-02T00:00:00.000Z' : null,
            trashedAt: next() < 0.1 ? '2026-09-04T00:00:00.000Z' : null,
          }));
        const titles = [
          { id: 'lib-1', title: 'Week 4' },
          { id: 'lib-2', title: ' note ' },
          ...imported.map((ref) => ({ id: ref.id, title: ref.title })),
        ];
        const context = (counter = { value: 0 }) => ({
          sourceId: id,
          imported,
          titles,
          existing,
          newId: () => `new-${(counter.value += 1)}`,
        });
        const plain = (plan: ReturnType<typeof planSourceImport>) => ({
          ...JSON.parse(JSON.stringify({ ...plan, notes: undefined })),
          notes: plan.notes.map(({ source, doc, ...rest }) => ({
            ...rest,
            source: source.sourceKey,
            doc: JSON.parse(JSON.stringify(doc)),
          })),
        });
        expect(plain(planSourceImport(expected, context())), label).toEqual(
          plain(legacyPlan(expected, context())),
        );
      }
    }
  });
});
