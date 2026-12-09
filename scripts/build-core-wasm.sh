#!/usr/bin/env bash
# Builds notabene-core to WASM for the webview, the dev shell and Vitest
# (plan §7 item 0), into src/lib/core/wasm/.
#
# The output is committed, so `pnpm dev` and `pnpm test` need no Rust
# toolchain. `src/lib/core/freshness.test.ts` recomputes the source hash
# written here and fails when the committed bundle is older than the Rust it
# came from: rerun this script after any change under src-tauri/core or
# src-tauri/core-wasm.
#
# Needs: rustup toolchain install 1.96.0 --profile minimal --target wasm32-unknown-unknown
#        cargo install wasm-bindgen-cli --version <the version pinned below>
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
crate="$root/src-tauri/core-wasm"
out="$root/src/lib/core/wasm"
# Match the Unicode 17 casing used by the JavaScript parity fixtures.
toolchain=1.96.0

pinned="$(sed -n 's/^wasm-bindgen = "=\(.*\)"$/\1/p' "$crate/Cargo.toml")"
installed="$(wasm-bindgen --version 2>/dev/null | awk '{print $2}' || true)"
if [[ "$installed" != "$pinned" ]]; then
  echo "wasm-bindgen-cli $pinned is required (found: ${installed:-none})." >&2
  echo "  cargo install wasm-bindgen-cli --version $pinned --locked" >&2
  exit 1
fi

cargo "+$toolchain" build --locked --manifest-path "$crate/Cargo.toml" --release --target wasm32-unknown-unknown
rm -rf "$out"
mkdir -p "$out"
wasm-bindgen \
  --target web \
  --out-dir "$out" \
  --out-name notabene_core \
  --remove-name-section \
  --remove-producers-section \
  "$crate/target/wasm32-unknown-unknown/release/notabene_core_wasm.wasm"

node "$root/scripts/core-source-hash.mjs" --write "$out/build.json" "$pinned"
echo "notabene-core WASM: $(wc -c < "$out/notabene_core_bg.wasm") bytes"
