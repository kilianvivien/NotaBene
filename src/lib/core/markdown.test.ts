/**
 * Markdown ↔ document, TypeScript against the core (plan §7 item 1).
 *
 * The Rust reader mirrors the TypeScript regexes, backtracking included; this
 * is what holds it there. Real Markdown, every real document's export, and a
 * seeded corpus of generated lines built from the dialect's own tokens, in
 * both wiki dialects — every document and every string equal. A wider
 * sweep: `MD_SEED=<n> MD_CASES=<count> pnpm vitest run src/lib/core/markdown`.
 */
import { describe, expect, it } from 'vitest';
import {
  docToMarkdown,
  markdownToDoc,
  type MarkdownParseOptions,
} from '@/editor/markdown';
import { coreDocToMarkdown, coreMarkdownToDoc } from '@/lib/core';
import { NoteDocSchema } from '@/lib/schema';
import { RICH_MARKDOWN, realDocuments, SHAPED_DOCUMENTS } from './fixtures/documents';

/** Plain-object form of a TypeScript document: `undefined` keys dropped. */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

const resolveWikiLink = (target: string) => ({
  title: `«${target.split('/').pop()}»`,
  noteId: target.length % 2 ? `id_${target.length}` : null,
});

const DIALECTS: MarkdownParseOptions[] = [
  {},
  { wikiLinks: 'obsidian' },
  { wikiLinks: 'obsidian', resolveWikiLink },
];

function expectSameDoc(markdown: string): void {
  for (const options of DIALECTS) {
    const expected = plain(markdownToDoc(markdown, options));
    const actual = coreMarkdownToDoc(markdown, options);
    expect(
      actual,
      `${options.wikiLinks ?? 'notabene'}: ${JSON.stringify(markdown)}`,
    ).toEqual(expected);
  }
}

/** A small deterministic generator (mulberry32), so a failure reproduces. */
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

const TOKENS = [
  ' ',
  '  ',
  '\t',
  ' ',
  ' ',
  'a',
  'mot',
  'É',
  '😀',
  '1',
  '42',
  '.',
  ')',
  '#',
  '##',
  '######',
  '#######',
  '-',
  '---',
  '*',
  '**',
  '***',
  '+',
  '_',
  '=',
  '==',
  '`',
  '```',
  '```js',
  '```notabene-drawing',
  '$',
  '$$',
  '>',
  '> ',
  '[',
  ']',
  '(',
  ')',
  '[[',
  ']]',
  '|',
  '\\|',
  '[^',
  '[^fn-1]',
  '[^en-2]:',
  '[^fn-1]: note',
  '[task:',
  't1|',
  '![',
  '](asset:',
  'img',
  '[!',
  '[!INFO]',
  '[!warning]+',
  '[!TOGGLE',
  '[!toggle Label]',
  '[ ]',
  '[x]',
  '[X]',
  'http://x',
  ':',
  ':---:',
  '| --- |',
  '#heading',
  '/',
  '.md',
  '^',
  '{"a":1}',
  '{',
  '}',
  '"',
  ',',
  '\r',
  '\r\n',
];

function generatedLine(next: () => number): string {
  const length = 1 + Math.floor(next() * 8);
  let line = '';
  for (let i = 0; i < length; i += 1) line += TOKENS[Math.floor(next() * TOKENS.length)];
  return line;
}

function generatedDocument(next: () => number): string {
  const lines = 1 + Math.floor(next() * 10);
  return Array.from({ length: lines }, () => generatedLine(next)).join('\n');
}

describe('Markdown, TypeScript against the core', () => {
  it('reads the rich fixture the same way', () => {
    expectSameDoc(RICH_MARKDOWN);
  });

  it('reads every real document’s export the same way, and writes it the same way', () => {
    const docs = [...realDocuments(), ...SHAPED_DOCUMENTS].map((doc) =>
      NoteDocSchema.parse(doc),
    );
    for (const doc of docs) {
      const markdown = docToMarkdown(doc);
      expect(coreDocToMarkdown(doc)).toBe(markdown);
      expectSameDoc(markdown);
    }
  });

  it('agrees on a generated corpus of the dialect’s own tokens', () => {
    const next = random(Number(process.env.MD_SEED ?? 1_808));
    for (let i = 0; i < Number(process.env.MD_CASES ?? 4_000); i += 1) {
      const markdown = generatedDocument(next);
      expectSameDoc(markdown);
      const doc = markdownToDoc(markdown);
      expect(coreDocToMarkdown(doc), JSON.stringify(markdown)).toBe(docToMarkdown(doc));
    }
  });

  it('reads the editor test suite’s fixtures the same way', () => {
    for (const markdown of [
      'Claim[^fn-1] and coda[^en-1].\n\n[^fn-1]: Source note\n[^en-1]: Closing note',
      'A **bold** and *slanted* idea with `code`, ==marked==, $x^2$, [a link](https://example.com), [[Limits|note_limits]] and [task:task_1|Problem set 3].',
      '> [!SUMMARY] Le leader…\n> suite',
      '> [!note]- Folded\n> body',
      '> [!TOGGLE]\n> hidden',
      '| one |\n| --- |\n| a \\| b |',
      '1. first\n2) second\n- third',
      '```notabene-mindmap\n{"data":{"nodes":[{"label":"A"}]},"svg":"<svg/>"}\n```',
      '```notabene-drawing\nnot json\n```',
      '![caption](asset:abc123)',
      '[[Physics/Week 4.MD#Damping|alias]] [[#Heading]] [[^block]] [[ |x]]',
    ]) {
      expectSameDoc(markdown);
    }
  });
});
