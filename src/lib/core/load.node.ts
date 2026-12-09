/**
 * Loads the core's WASM under Vitest, from disk: there is no server to fetch
 * it from. Replaces `load.ts` through `test.alias` in `vite.config.ts`.
 * A path, not a `URL`: under jsdom, `URL` is jsdom's, which Node's `fs`
 * refuses.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initSync } from './wasm/notabene_core.js';

export async function loadCore(): Promise<void> {
  initSync({
    module: readFileSync(join(import.meta.dirname, 'wasm/notabene_core_bg.wasm')),
  });
}
