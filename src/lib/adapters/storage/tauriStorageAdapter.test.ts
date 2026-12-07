import { expect, it, vi } from 'vitest';

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn() }));

import { tauriStorageAdapter } from './tauriStorageAdapter';

it('cleans up the progress listener and skips a backup stopped during setup', async () => {
  const controller = new AbortController();
  const unlisten = vi.fn();
  listen.mockImplementationOnce(async () => {
    controller.abort();
    return unlisten;
  });

  await expect(
    tauriStorageAdapter.writeBackup!('lecture.notabene-backup', {
      onProgress: vi.fn(),
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).not.toHaveBeenCalled();
  expect(unlisten).toHaveBeenCalledOnce();
});
