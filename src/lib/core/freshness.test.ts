/**
 * The committed WASM bundle must come from the Rust it claims to.
 *
 * `scripts/build-core-wasm.sh` records the hash of the core's source beside
 * the bundle. A Rust change without a rebuild would leave the webview running
 * the old rule while the app's native side runs the new one — the very drift
 * the core exists to end — so it fails here instead.
 */
import { describe, expect, it } from 'vitest';
import build from './wasm/build.json';
// @ts-expect-error -- a Node script, without types; run only by this test.
import { coreSourceHash } from '../../../scripts/core-source-hash.mjs';
import { coreVersion } from '@/lib/core';

describe('the core WASM bundle', () => {
  it('was built from the current Rust source', () => {
    expect(
      build.sourceHash,
      'src-tauri/core changed since the WASM was built: run scripts/build-core-wasm.sh',
    ).toBe((coreSourceHash as (root: string) => string)(process.cwd()));
  });

  it('loads and answers', () => {
    expect(coreVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
