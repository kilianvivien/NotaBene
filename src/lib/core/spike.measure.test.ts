/**
 * Plan §7 item 0's spike numbers, on demand: `NOTABENE_CORE_MEASURE=1 pnpm
 * vitest run src/lib/core/spike.measure.test.ts`. Prints, asserts nothing
 * about speed — timings in a shared test run are not a gate.
 */
import { describe, it } from 'vitest';
import { docToMarkdown, markdownToDoc } from '@/editor/markdown';
import * as core from '@/lib/core';
import { flattenDoc } from '@/lib/notes/docText';
import { fold } from '@/lib/search/fold';
import { foldKey, wordsIn } from '@/lib/vocabulary/text';
import { RICH_MARKDOWN } from './fixtures/documents';

const run = process.env.NOTABENE_CORE_MEASURE === '1' ? it : it.skip;

function time(label: string, iterations: number, body: () => void): number {
  for (let i = 0; i < Math.min(50, iterations); i += 1) body();
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) body();
  const each = (performance.now() - start) / iterations;
  process.stderr.write(
    `${label.padEnd(58)} ${(each * 1000).toFixed(2).padStart(10)} µs\n`,
  );
  return each;
}

describe('core spike measurements', () => {
  run('compares TypeScript and the WASM core', { timeout: 120_000 }, () => {
    const long = markdownToDoc(
      Array.from({ length: 60 }, () => RICH_MARKDOWN).join('\n'),
    );
    const words = core.docStatsJson(JSON.stringify(long)).words;
    console.log(
      `long document: ${words} words, ${JSON.stringify(long).length} bytes of JSON`,
    );
    const short = 'Théorème de Green — Résumé';

    time('fold, short string, TS', 100_000, () => fold(short));
    time('fold, short string, WASM', 100_000, () => core.searchFold(short));
    time('foldKey, short string, TS', 100_000, () => foldKey(short));
    time('foldKey, short string, WASM', 100_000, () => core.foldKey(short));
    const text = core.flattenDocJson(JSON.stringify(long));
    time('wordsIn, long note, TS', 50, () => wordsIn(text));
    time('wordsIn, long note, WASM', 50, () => core.wordsIn(text));
    time('flattenDoc, long note, TS walk', 200, () => flattenDoc(long));
    time('flattenDoc, long note, JSON.stringify + WASM', 200, () =>
      core.flattenDocJson(JSON.stringify(long)),
    );
    time('JSON.stringify alone, long note', 200, () => JSON.stringify(long));

    const markdown = docToMarkdown(long);
    process.stderr.write(`long Markdown: ${markdown.length} characters\n`);
    time('markdownToDoc, long note, TS', 50, () => markdownToDoc(markdown));
    time('markdownToDoc, long note, WASM + JSON.parse', 50, () =>
      core.coreMarkdownToDoc(markdown),
    );
    time('docToMarkdown, long note, TS', 50, () => docToMarkdown(long));
    time('docToMarkdown, long note, JSON.stringify + WASM', 50, () =>
      core.coreDocToMarkdown(long),
    );

    // The in-memory graph: 3,000 notes, every title against every text.
    const titles = Array.from({ length: 3000 }, (_, i) => `Concept number ${i}`);
    const texts = Array.from({ length: 3000 }, (_, i) =>
      `Notes on concept number ${(i * 7) % 3000} and a long tail of prose. `.repeat(20),
    );
    // The per-title TypeScript matchers this replaced measured 103 ms here
    // (2026-12-09, Node 22, Linux); they are gone, so the figure is recorded
    // in the plan rather than re-measured.
    time('graph mentions, 300 notes × 300 titles, WASM index', 3, () => {
      const index = new core.MentionIndex(titles.slice(0, 300));
      for (const t of texts.slice(0, 300)) index.mentionsIn(t);
      index.free();
    });
    time('graph mentions, 3,000 notes × 3,000 titles, WASM index', 3, () => {
      const index = new core.MentionIndex(titles);
      for (const t of texts) index.mentionsIn(t);
      index.free();
    });
  });
});
