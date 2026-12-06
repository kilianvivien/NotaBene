/**
 * Content-addressed blob store: images, drawing renders, attachment payloads,
 * generated audio.
 *
 * Addressing by content hash means pasting the same lecture slide into ten
 * notes costs one copy on disk, and a note that references an asset can never
 * point at bytes that quietly changed underneath it.
 */
import type { Asset, CompactOutcome } from '@/lib/schema';

export interface AssetAdapter {
  /** Store bytes and return the asset row. Idempotent: re-storing identical
   * bytes returns the existing asset rather than a duplicate. */
  put(bytes: Blob, meta?: { mime?: string }): Promise<Asset>;
  get(assetId: string): Promise<Blob | null>;
  /** Optional native binary read. End is exclusive; each call is at most 1 MiB. */
  readRange?(assetId: string, start: number, end: number): Promise<ArrayBuffer>;
  /** A URL the webview can render: `blob:` in the browser, a streamed
   * scheme on the desktop that reads from disk in ranges. Callers revoke a
   * `blob:` URL they no longer need and leave any other alone. */
  urlFor(assetId: string): Promise<string | null>;
  stat(assetId: string): Promise<Asset | null>;
  /** Desktop only: re-encode an audio asset at Compact quality and store the
   * result as a new asset, checked to decode at the same length. It changes no
   * attachment; the caller repoints them, then collects garbage. */
  compactAudio?(assetId: string): Promise<CompactOutcome>;
  /** Drop assets no durable document or attachment references any more. */
  collectGarbage(): Promise<{ removed: number; bytes: number }>;
}
