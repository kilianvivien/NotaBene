/**
 * Loads the core's WASM in the webview and the dev shell.
 *
 * Asynchronous on purpose: Chrome refuses to compile a module this size
 * synchronously on the main thread, and `pnpm dev` and the e2e suite run
 * there. Vitest swaps this file for `load.node.ts` (see `vite.config.ts`).
 */
import { measured } from '@/lib/perf';
import init from './wasm/notabene_core.js';
import wasmUrl from './wasm/notabene_core_bg.wasm?url';

export async function loadCore(): Promise<void> {
  // Part of cold start, so it is a row of its own (plan §7's exit criteria).
  await measured('notabene-core-load', () => init({ module_or_path: wasmUrl }));
}
