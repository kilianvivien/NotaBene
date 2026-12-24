#!/usr/bin/env node
/**
 * What the webview loads before it is ready, and how long that takes.
 *
 *   pnpm build && pnpm bench:launch [dist] [runs]
 *
 * It uses the installed Chrome, as `pnpm e2e` does; set NB_CHROMIUM to use
 * another Chromium.
 *
 * Serves a production build and opens it in Chromium with an empty in-memory
 * library, so it sees script weight and start-up order: not SQLite, not
 * WKWebView, not native launch. Compare two builds on one machine, never the
 * figure with the plan's desktop targets (§9.2 measures those).
 */
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const [outDir = 'dist', runs = '10'] = process.argv.slice(2);
const server = await preview({
  build: { outDir },
  preview: { port: 0, host: '127.0.0.1' },
  logLevel: 'error',
});
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch(
  process.env.NB_CHROMIUM
    ? { executablePath: process.env.NB_CHROMIUM }
    : { channel: 'chrome' },
);
const samples = [];
let weight;
try {
  for (let run = 0; run <= Number(runs); run++) {
    const context = await browser.newContext();
    const page = await context.newPage();
    // A laptop core is faster than a throttled one, but the ratio between two
    // builds is steadier when parsing dominates the noise.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const loaded = [];
    page.on('response', (response) => {
      if (/\.(js|wasm|css)$/.test(new URL(response.url()).pathname))
        loaded.push(response.body().then((b) => [response.url(), b.length]));
    });
    await page.goto(url);
    await page.waitForFunction(() => performance.getEntriesByName('notabene-ready')[0]);
    const ready = await page.evaluate(
      () => performance.getEntriesByName('notabene-ready')[0].startTime,
    );
    const sizes = await Promise.all(loaded);
    await context.close();
    // The first run warms the server and the browser.
    if (run === 0) {
      const total = (type) =>
        sizes.filter(([u]) => u.endsWith(type)).reduce((sum, [, n]) => sum + n, 0);
      weight = { js: total('.js'), wasm: total('.wasm'), css: total('.css') };
    } else samples.push(ready);
  }
} finally {
  await browser.close();
  await server.close();
}
samples.sort((a, b) => a - b);
const kb = (n) => `${(n / 1000).toFixed(0)} kB`;
console.log(`js ${kb(weight.js)}, wasm ${kb(weight.wasm)}, css ${kb(weight.css)}`);
console.log(
  `navigation to ready, 4x CPU throttle: median ${samples[samples.length >> 1].toFixed(0)} ms, ` +
    `min ${samples[0].toFixed(0)}, max ${samples.at(-1).toFixed(0)} (${samples.length} runs)`,
);
process.exit(0);
