/** Asset store backed by the on-disk content-addressed directory in the app
 * data dir. The Rust side owns hashing and the sharded directory layout.
 *
 * Bytes cross IPC raw, never as base64 (plan §6 item 1), and anything that
 * only shows an asset — an image in a note, the lecture player — gets an
 * `nbasset:` URL that WebKit reads from disk in ranges, so a 90-minute
 * recording is never held whole in the webview. The scheme is known here and
 * nowhere else: callers see an opaque URL. */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { CompactOutcomeSchema, type Asset } from '@/lib/schema';
import type { AssetAdapter } from './AssetAdapter';

/** Registered by `src-tauri/src/asset_protocol.rs`. */
const ASSET_SCHEME = 'nbasset';
const ASSET_ID = /^[0-9a-f]{64}$/;

export const tauriAssetAdapter: AssetAdapter = {
  async put(bytes, meta) {
    return invoke<Asset>('assets_put', await bytes.arrayBuffer(), {
      headers: {
        'x-notabene-mime': meta?.mime || bytes.type || 'application/octet-stream',
      },
    });
  },

  async get(assetId) {
    const asset = await invoke<Asset | null>('assets_stat', { assetId });
    if (!asset) return null;
    const data = await invoke<ArrayBuffer>('assets_get', { assetId });
    return new Blob([data], { type: asset.mime });
  },

  readRange: (assetId, start, end) =>
    invoke<ArrayBuffer>('assets_read_range', { assetId, start, end }),

  async urlFor(assetId) {
    if (!ASSET_ID.test(assetId)) return null;
    // The protocol answers 404 for an id with no row, but a caller deciding
    // between "missing" and "loading" needs to know before it sets `src`.
    const asset = await invoke<Asset | null>('assets_stat', { assetId });
    return asset ? convertFileSrc(assetId, ASSET_SCHEME) : null;
  },
  stat: (assetId: string) => invoke<Asset | null>('assets_stat', { assetId }),

  compactAudio: async (assetId) =>
    CompactOutcomeSchema.parse(await invoke('assets_compact_audio', { assetId })),

  collectGarbage: () =>
    invoke<{ removed: number; bytes: number }>('assets_collect_garbage'),
};
