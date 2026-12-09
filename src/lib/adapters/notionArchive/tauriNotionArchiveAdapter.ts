import { invoke } from '@tauri-apps/api/core';
import { z } from 'zod';
import type { NotionArchiveAdapter } from './NotionArchiveAdapter';

const ManifestSchema = z.object({
  paths: z.array(z.string()),
  pages: z.array(z.object({ path: z.string(), text: z.string() })),
});

export const tauriNotionArchiveAdapter: NotionArchiveAdapter = {
  async open(path) {
    const manifest = ManifestSchema.parse(await invoke('notion_open', { path }));
    return {
      ...manifest,
      async read(entry) {
        return new Uint8Array(await invoke<ArrayBuffer>('notion_read', { path: entry }));
      },
    };
  },
  close: () => invoke<void>('notion_close'),
};
