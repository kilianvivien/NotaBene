#!/usr/bin/env node
/**
 * The hash of everything the core's WASM bundle is built from.
 *
 * `--write <file> <wasm-bindgen version>` records it beside the bundle
 * (`scripts/build-core-wasm.sh`); imported, `coreSourceHash()` recomputes it
 * for `src/lib/core/freshness.test.ts`. Paths are sorted and separated from
 * contents, so a rename changes the hash as surely as an edit.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
const INPUTS = [
  'scripts/build-core-wasm.sh',
  'src-tauri/core/Cargo.toml',
  'src-tauri/core/src',
  'src-tauri/core-wasm/Cargo.toml',
  'src-tauri/core-wasm/Cargo.lock',
  'src-tauri/core-wasm/src',
];

function files(root, path) {
  const absolute = join(root, path);
  if (!statSync(absolute).isDirectory()) return [path];
  return readdirSync(absolute).flatMap((name) => files(root, join(path, name)));
}

/** `root` is the repository: Vitest passes its working directory. */
export function coreSourceHash(root) {
  const hash = createHash('sha256');
  const all = INPUTS.flatMap((input) => files(root, input))
    .map((path) => relative('.', path).split('\\').join('/'))
    .sort();
  for (const path of all) {
    hash.update(path);
    hash.update('\0');
    hash.update(readFileSync(join(root, path)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

if (process.argv[2] === '--write') {
  const [, , , target, wasmBindgen] = process.argv;
  const root = resolve(dirname(process.argv[1]), '..');
  const build = { sourceHash: coreSourceHash(root), wasmBindgen };
  writeFileSync(target, `${JSON.stringify(build, null, 2)}\n`);
}
