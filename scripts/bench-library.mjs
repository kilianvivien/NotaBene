// The work that grows with the library, on the production bundle in a browser
// (docs/plan.md §2.1 step 8): opening the graph, importing a folder, and a
// course to PDF. The library is made up and in memory, so reads and writes cost
// nothing like SQLite. Their native halves are in `db/year_benchmark.rs`.
//
//   node scripts/bench-library.mjs [--root=other/checkout]
import { chromium } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build, preview, mergeConfig, loadConfigFromFile } from 'vite';

const root = path.resolve(
  process.argv.find((arg) => arg.startsWith('--root='))?.slice(7) ?? '.',
);
const out = await mkdtemp(path.join(tmpdir(), 'nb-bench-'));
const hooks = `
import { library as benchLibrary, exporter as benchExporter, assets as benchAssets } from './lib/adapters';
import { createNote as benchNote, createCourse as benchCourse } from './lib/schema';
import { planSourceImportCommand as benchPlan, applySourceImportCommand as benchApply } from './lib/commands/sourceImportCommands';
import { exportNotesCommand as benchExport } from './lib/commands/exportCommands';
import { useUiStore as benchUi } from './lib/state/uiStore';
globalThis.__bench = { ui: benchUi, library: benchLibrary, exporter: benchExporter, assets: benchAssets, note: benchNote, course: benchCourse, plan: benchPlan, apply: benchApply, export: benchExport };
{
  await benchLibrary.init();
  const words = 'analyse mitochondrie energy the and cell theorem proof limite fonction lecture notes because between matter'.split(' ');
  const picture = async (salt) => {
    const canvas = new OffscreenCanvas(320, 240);
    const ink = canvas.getContext('2d');
    for (let i = 0; i < 40; i++) { ink.fillStyle = 'hsl(' + ((salt * 37 + i * 19) % 360) + ' 60% 60%)'; ink.fillRect((i * 31) % 320, (i * 17 + salt) % 240, 60, 40); }
    return canvas.convertToBlob({ type: 'image/png' });
  };
  globalThis.__bench.picture = picture;
  for (let i = 0; i < 8; i++) await benchLibrary.upsertCourse(benchCourse({ id: 'c' + i, name: 'Course ' + i, order: i }));
  const images = [];
  for (let i = 0; i < 60; i++) images.push((await benchAssets.put(await picture(i))).id);
  await benchLibrary.upsertNotes(Array.from({ length: 1500 }, (_, i) => {
    const body = Array.from({ length: 11 }, (_, p) => ({ type: 'paragraph', content: [{ type: 'text', text: Array.from({ length: 60 }, (_, w) => words[(w * 7 + i * 3 + p) % words.length]).join(' ') + '. ' }] }));
    for (let k = 1; k <= 2 && i >= 16; k++) { const to = (i - 8 * (1 + ((i * 7 + k * 5) % Math.floor(i / 8)))) ; if (to >= 0) body[k].content.push({ type: 'wikiLink', attrs: { noteId: 'n' + to, title: 'Lecture ' + to, label: null } }); }
    if (i % 3 === 0) body.splice(4, 0, { type: 'image', attrs: { assetId: images[i % 60], alt: 'Figure' } });
    return benchNote({ id: 'n' + i, title: 'Lecture ' + i, courseId: 'c' + (i % 8), doc: { type: 'doc', content: body }, plainText: body.map((b) => b.content?.[0]?.text ?? '').join('\\n'), updatedAt: new Date(Date.UTC(2026, 1, 1, 0, 0, -i)).toISOString() });
  }));
}
`;
const imports = hooks.match(/^import .*$/gm).join('\n') + '\n';
const { config } = await loadConfigFromFile(
  { command: 'build', mode: 'production' },
  undefined,
  root,
);
const shared = mergeConfig(config, {
  configFile: false,
  root,
  logLevel: 'error',
  build: { outDir: out, emptyOutDir: true, reportCompressedSize: false },
  preview: { port: 0, strictPort: false },
  plugins: [
    {
      name: 'bench-hooks',
      enforce: 'pre',
      transform: (code, id) =>
        id.endsWith('/src/main.tsx')
          ? imports +
            code.replace(
              'const root = document',
              (m) => hooks.replace(/^import .*$/gm, '') + m,
            )
          : undefined,
    },
  ],
});
await build(shared);
const server = await preview(shared);
const browser = await chromium.launch({ channel: 'chrome' });
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
try {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  page.on('pageerror', (error) => console.error(error.message));
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  await page.waitForTimeout(2500);

  const graph = [];
  for (let i = 0; i < 8; i++) {
    const from = await page.evaluate(() => {
      performance.clearMeasures('notabene-graph-settled');
      globalThis.__bench.ui.getState().setGraphOpen(true);
      return performance.now();
    });
    await page.waitForFunction(
      () => performance.getEntriesByName('notabene-graph-settled').length,
      null,
      { timeout: 15000 },
    );
    graph.push(
      await page.evaluate((start) => {
        const [entry] = performance.getEntriesByName('notabene-graph-settled');
        return {
          settled: entry.startTime + entry.duration - start,
          layout: entry.duration,
        };
      }, from),
    );
    await page.waitForTimeout(300);
    await page.evaluate(() => globalThis.__bench.ui.getState().setGraphOpen(false));
    await page.waitForTimeout(300);
  }
  const first = graph.shift();
  console.log(
    `Graph, 1,500 notes: first ${first.settled.toFixed(0)} ms; then median ${median(graph.map((g) => g.settled)).toFixed(0)} ms (layout ${median(graph.map((g) => g.layout)).toFixed(0)} ms)`,
  );

  const rest = await page.evaluate(async () => {
    const b = globalThis.__bench;
    const attachments = [];
    for (let i = 0; i < 100; i++) {
      const blob = await b.picture(1000 + i);
      attachments.push({ key: 'p' + i, name: 'p' + i + '.png', load: async () => blob });
    }
    const notes = Array.from({ length: 500 }, (_, i) => ({
      sourceKey: 'Lecture ' + i + '.md',
      displayPath: 'Course ' + (i % 8) + '/Week ' + (i % 12) + '/Lecture ' + i + '.md',
      title: 'Imported lecture ' + i,
      markdown:
        '## Part one\n\nSee [[Imported lecture ' +
        ((i + 7) % 500) +
        ']] and **bold**.\n\n- one\n- two\n\n' +
        (i % 5 ? '' : '![Figure](p' + i / 5 + ')\n\n') +
        'A paragraph about energy, cells and proof, long enough to be one.\n\n'.repeat(
          40,
        ),
      folders: ['Course ' + (i % 8), 'Week ' + (i % 12)],
      tags: [{ namespace: null, name: 'exam' }],
      aliases: [],
      attachments: i % 5 ? new Map() : new Map([['p' + i / 5, attachments[i / 5]]]),
      warnings: [],
    }));
    const step = async (work) => {
      const from = performance.now();
      const result = await work();
      if (!result.ok) throw new Error(JSON.stringify(result));
      return [performance.now() - from, result.value];
    };
    const scan = { label: 'Vault', notes, skipped: [], warnings: [] };
    const [plan, planned] = await step(() => b.plan(scan, 'obsidian', 'update'));
    const [apply, summary] = await step(() =>
      b.apply(planned, { mapping: { kind: 'folders' }, keepTags: true }),
    );
    let bytes = 0;
    b.exporter.write = async (request) => {
      bytes = request.files[0].contents.size;
      return { ok: true, path: 'x' };
    };
    const ids = Array.from({ length: 188 }, (_, i) => 'n' + i * 8).filter(
      (id) => Number(id.slice(1)) < 1500,
    );
    const ticks = [];
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      ticks.push(now - last);
      last = now;
    }, 10);
    const [pdf] = await step(() =>
      b.export(ids, {
        format: 'pdf',
        layout: 'combined',
        includeToc: true,
        destination: 'x',
      }),
    );
    clearInterval(timer);
    ticks.push(performance.now() - last);
    return {
      plan,
      apply,
      summary,
      pdf,
      bytes,
      notes: ids.length,
      frozen: Math.max(...ticks),
    };
  });
  console.log(
    `Import, 500 notes: plan ${rest.plan.toFixed(0)} ms, write ${rest.apply.toFixed(0)} ms`,
    JSON.stringify(rest.summary),
  );
  console.log(
    `PDF, a course of ${rest.notes} notes: ${rest.pdf.toFixed(0)} ms, ${(rest.bytes / 1e6).toFixed(1)} MB, longest freeze ${rest.frozen.toFixed(0)} ms`,
  );
} finally {
  await browser.close();
  await server.close();
  await rm(out, { recursive: true, force: true });
}
