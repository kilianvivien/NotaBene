// Launch and typing on the production bundle, in a browser (docs/plan.md §2.1
// step 2). The desktop window is still the number that counts: the library
// here is in memory, so a save runs on the page's own thread. Compare two
// builds with it, never a build with the Tauri targets.
//
//   node scripts/bench-open-type.mjs [--root=other/checkout] [--profile]
//     [--browser=webkit]
//
// The hooks it needs are added to a temporary build and ship in no other.
import { chromium, webkit } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build, preview, mergeConfig, loadConfigFromFile } from 'vite';

const flag = (name) =>
  process.argv.find((arg) => arg.startsWith(`--${name}`))?.split('=')[1] ??
  process.argv.includes(`--${name}`);
const profile = flag('profile') === true;
const engine = flag('browser') === 'webkit' ? webkit : chromium;
const root = path.resolve(flag('root') || '.');
const out = await mkdtemp(path.join(tmpdir(), 'nb-bench-'));

const hooks = `
import { library as benchLibrary } from './lib/adapters';
import { createNote as benchNote, createCourse as benchCourse, createTask as benchTask } from './lib/schema';
import { useEditorStore as benchEditor } from './lib/state/editorStore';
{
  const seed = globalThis.__benchSeed;
  const started = performance.now();
  const words = 'analyse mitochondrie energy the and cell theorem proof limite fonction lecture notes because between matter'.split(' ');
  const text = (n, salt) => Array.from({ length: n }, (_, i) => words[(i * 7 + salt * 3 + ((i * i) % 11)) % words.length] + ((i + salt) % 9 === 0 ? salt % 97 : '')).join(' ');
  const body = (n, salt) => ({ type: 'doc', content: Array.from({ length: Math.ceil(n / 60) }, (_, i) => i % 12 === 0
    ? { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Part ' + i }] }
    : { type: 'paragraph', content: [{ type: 'text', text: text(60, salt + i) }] }) });
  await benchLibrary.init();
  for (let i = 0; i < 8; i++) await benchLibrary.upsertCourse(benchCourse({ id: 'c' + i, name: 'Course ' + i, order: i }));
  const note = (id, n, salt, extra = {}) => {
    const doc = body(n, salt);
    return benchNote({ id, title: 'Lecture ' + salt, courseId: 'c' + (salt % 8), doc, plainText: doc.content.map((b) => b.content[0].text).join('\\n'), updatedAt: new Date(Date.UTC(2026, 1, 1, 0, 0, -salt)).toISOString(), ...extra });
  };
  await benchLibrary.upsertNotes([note('open', seed.words, 0), ...Array.from({ length: seed.notes }, (_, i) => note('n' + i, 120, i + 1))]);
  for (let i = 0; i < 60; i++) await benchLibrary.upsertTask(benchTask({ title: 'Task ' + i }));
  const calls = (globalThis.__benchCalls = []);
  let proto = benchLibrary;
  const names = new Set();
  while (proto && proto !== Object.prototype) { Object.getOwnPropertyNames(proto).forEach((n) => names.add(n)); proto = Object.getPrototypeOf(proto); }
  // The adapter's calls to itself are neither counted nor delayed.
  const inner = Object.create(benchLibrary);
  for (const name of names) {
    const real = benchLibrary[name];
    if (typeof real !== 'function' || name === 'constructor') continue;
    inner[name] = real;
    benchLibrary[name] = function (...args) {
      if (seed.serial) {
        const row = { name, at: performance.now(), sent: 0, received: 0 };
        calls.push(row);
        // Tauri answers the library's synchronous commands one at a time.
        const turn = (globalThis.__benchTurn = (globalThis.__benchTurn ?? Promise.resolve()).then(() => new Promise((r) => setTimeout(r, seed.serial))));
        return turn.then(() => real.apply(inner, args)).then((value) => {
          if (name === 'getNote') globalThis.__benchBeforeNote ??= calls.indexOf(row);
          return value;
        });
      }
      const result = real.apply(inner, args);
      if (result instanceof Promise) {
        const row = { name, at: performance.now(), sent: JSON.stringify(args).length, received: 0 };
        calls.push(row);
        result.then((value) => { row.received = (JSON.stringify(value) ?? '').length; }, () => {});
      }
      return result;
    };
  }
  globalThis.__benchEditor = benchEditor;
  globalThis.__benchSeeded = performance.now() - started;
  globalThis.__benchBoot = started;
  new MutationObserver((_, self) => {
    if (!document.documentElement.dataset.ready) return;
    self.disconnect();
    globalThis.__benchReady = performance.now();
  }).observe(document.documentElement, { attributes: true });
  new MutationObserver((_, self) => {
    if (!document.querySelector('.nb-prosemirror[contenteditable="true"] p')) return;
    self.disconnect();
    requestAnimationFrame(() => setTimeout(() => { globalThis.__benchEditable = performance.now(); }, 0));
  }).observe(document.documentElement, { childList: true, subtree: true });
}
`;
const { config } = await loadConfigFromFile(
  { command: 'build', mode: 'production' },
  undefined,
  root,
);
const shared = mergeConfig(config, {
  configFile: false,
  root,
  logLevel: 'error',
  build: {
    outDir: out,
    emptyOutDir: true,
    minify: !profile,
    reportCompressedSize: false,
  },
  preview: { port: 0, strictPort: false },
  plugins: [
    {
      name: 'bench-hooks',
      enforce: 'pre',
      transform: (code, id) =>
        id.endsWith('/src/main.tsx')
          ? code
              .replace(
                'const root = document',
                (m) => hooks.replace(/^import .*$/gm, '') + m,
              )
              .replace(/^/, hooks.match(/^import .*$/gm).join('\n') + '\n')
          : undefined,
    },
  ],
});
await build(shared);
const server = await preview(shared);
const url = server.resolvedUrls.local[0];
const browser = await engine.launch(
  engine === chromium
    ? { channel: 'chrome' }
    : { executablePath: process.env.NB_WEBKIT || undefined },
);

const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? Number(
        sorted[
          Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
        ].toFixed(1),
      )
    : null;
};

async function open(seed) {
  const context = await browser.newContext();
  await context.addInitScript((value) => {
    globalThis.__benchSeed = value;
    localStorage.setItem('notabene.lastOpenNote', 'open');
  }, seed);
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(
    () => document.documentElement.dataset.ready && globalThis.__benchEditable,
  );
  return { context, page };
}

const launches = [];
for (let i = 0; i < 12; i++) {
  const { context, page } = await open({ words: 4000, notes: 1500, serial: 3 });
  launches.push(
    await page.evaluate(() => ({
      scripts: globalThis.__benchBoot,
      editable: globalThis.__benchEditable - globalThis.__benchSeeded,
      complete: globalThis.__benchReady - globalThis.__benchSeeded,
      before: globalThis.__benchBeforeNote,
    })),
  );
  await context.close();
}
launches.splice(0, 2);
console.log(
  'Launch, 1,500 notes, 4,000-word last note, library calls answered in turn at 3 ms each (ms, seeding removed, median of 10)',
);
console.table({
  'scripts evaluated': percentile(
    launches.map((l) => l.scripts),
    0.5,
  ),
  'note editable': percentile(
    launches.map((l) => l.editable),
    0.5,
  ),
  'launch reads done': percentile(
    launches.map((l) => l.complete),
    0.5,
  ),
  'library calls before the note is asked for': percentile(
    launches.map((l) => l.before),
    0.5,
  ),
});

for (const words of [4000, 30000]) {
  const { context, page } = await open({ words, notes: 1500 });
  await page.waitForTimeout(3000);
  await page.locator('.nb-prosemirror > p').nth(3).click();
  await page.keyboard.press('End');
  await page.evaluate(() => {
    globalThis.__work = [];
    addEventListener(
      'keydown',
      () => {
        const from = performance.now();
        const channel = new MessageChannel();
        channel.port1.onmessage = () => globalThis.__work.push(performance.now() - from);
        channel.port2.postMessage(0);
      },
      true,
    );
    performance.clearMeasures('notabene-keystroke-paint');
  });
  const type = (value) => page.keyboard.type(value, { delay: 45 });
  await type(' warm up the editor first');
  await page.waitForTimeout(1500);
  let session;
  if (profile && engine === chromium) {
    session = await context.newCDPSession(page);
    await session.send('Profiler.enable');
    await session.send('Profiler.setSamplingInterval', { interval: 200 });
    await session.send('Profiler.start');
  }
  await page.evaluate(() => {
    globalThis.__work.length = 0;
    globalThis.__benchCalls.length = 0;
    performance.clearMeasures('notabene-keystroke-paint');
    performance.clearMeasures('notabene-editor-autosave');
  });
  await type(
    ' mitochondrie analysis because energy moves between cells and the proof of the theorem'.repeat(
      3,
    ),
  );
  const typed = await page.evaluate(() => ({
    work: [...globalThis.__work],
    paint: performance
      .getEntriesByName('notabene-keystroke-paint')
      .map((e) => e.duration),
  }));
  if (session) {
    const { profile: cpu } = await session.send('Profiler.stop');
    const self = new Map();
    const interval = (cpu.endTime - cpu.startTime) / cpu.samples.length / 1000;
    const byId = new Map(cpu.nodes.map((n) => [n.id, n]));
    const parent = new Map();
    cpu.nodes.forEach((n) => n.children?.forEach((c) => parent.set(c, n.id)));
    const total = new Map();
    for (const id of cpu.samples) {
      const seen = new Set();
      for (let at = id; at; at = parent.get(at)) {
        const { functionName, lineNumber } = byId.get(at).callFrame;
        const key = `${functionName || '(anonymous)'}:${lineNumber}`;
        if (at === id) self.set(key, (self.get(key) ?? 0) + interval);
        if (!seen.has(key)) total.set(key, (total.get(key) ?? 0) + interval);
        seen.add(key);
      }
    }
    for (const [name, map] of [
      ['self', self],
      ['total', total],
    ]) {
      console.log(`Top ${name} ms over ${typed.work.length} keys, ${words} words`);
      console.log(
        [...map]
          .sort((a, b) => b[1] - a[1])
          .slice(0, name === 'self' ? 25 : 70)
          .map(([k, v]) => `${v.toFixed(0).padStart(6)} ${k}`)
          .join('\n'),
      );
    }
  }
  await page.waitForTimeout(1500);
  const saves = await page.evaluate(() => ({
    count: performance.getEntriesByName('notabene-editor-autosave').length,
    calls: globalThis.__benchCalls.map(({ name, sent, received }) => ({
      name,
      bytes: sent + received,
    })),
  }));
  const perSave = {};
  for (const { name, bytes } of saves.calls) {
    const row = (perSave[name] ??= { calls: 0, bytes: 0 });
    row.calls++;
    row.bytes += bytes;
  }
  console.log(
    `Typing, ${words} words, ${typed.work.length} keys, ${saves.count} autosaves`,
  );
  console.table({
    'work per key p50': percentile(typed.work, 0.5),
    'work per key p95': percentile(typed.work, 0.95),
    'key to paint p50': percentile(typed.paint, 0.5),
    'key to paint p95': percentile(typed.paint, 0.95),
  });
  console.table(perSave);
  await context.close();
}
await browser.close();
await server.close();
await rm(out, { recursive: true, force: true });
