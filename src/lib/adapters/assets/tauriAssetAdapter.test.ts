import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  convertFileSrc: (path: string, protocol: string) => `${protocol}://localhost/${path}`,
}));

const { tauriAssetAdapter } = await import('./tauriAssetAdapter');
const ID = 'a'.repeat(64);
const asset = {
  id: ID,
  mime: 'image/png',
  bytes: 3,
  width: null,
  height: null,
  createdAt: '',
};

describe('tauriAssetAdapter', () => {
  beforeEach(() => invoke.mockReset());

  it('sends raw bytes with the MIME type in a header, never base64', async () => {
    invoke.mockResolvedValue(asset);
    await tauriAssetAdapter.put(
      new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    );
    const [command, body, options] = invoke.mock.calls[0] as [string, unknown, unknown];
    expect(command).toBe('assets_put');
    expect(body).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(body as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
    expect(options).toEqual({ headers: { 'x-notabene-mime': 'image/png' } });
  });

  it('gives a streamed URL for a stored asset and null for anything else', async () => {
    invoke.mockResolvedValueOnce(asset);
    expect(await tauriAssetAdapter.urlFor(ID)).toBe(`nbasset://localhost/${ID}`);
    invoke.mockResolvedValueOnce(null);
    expect(await tauriAssetAdapter.urlFor(ID)).toBeNull();
    expect(await tauriAssetAdapter.urlFor('../library.sqlite')).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('reads bytes in hand with the stored type', async () => {
    invoke.mockResolvedValueOnce(asset).mockResolvedValueOnce(new Uint8Array([7]).buffer);
    const blob = await tauriAssetAdapter.get(ID);
    expect(blob?.type).toBe('image/png');
    expect(blob?.size).toBe(1);
    invoke.mockResolvedValueOnce(null);
    expect(await tauriAssetAdapter.get(ID)).toBeNull();
  });
});
