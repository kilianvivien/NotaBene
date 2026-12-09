/** Desktop exports read the library and write files in Rust. Other features
 * can still send an already rendered file through the generic sink. */
import { Channel, invoke } from '@tauri-apps/api/core';
import { encodeBlobBase64 } from '@/lib/archive/base64';
import type { MathExpressions } from '@/lib/export/math';
import { newId } from '@/lib/schema/defaults';
import type { ExportAdapter, ExportResult } from './ExportAdapter';

interface ExportPreview {
  name: string;
  versions: { id: string; updatedAt: string }[];
  math: MathExpressions | null;
}

export const tauriExportAdapter: ExportAdapter = {
  async prepareNotes(noteIds, options) {
    const preview = await invoke<ExportPreview | null>('export_preview', {
      request: { noteIds, options },
    });
    if (!preview) return null;
    const { name, versions, math } = preview;

    return {
      name,
      write: async (destination, signal) => {
        signal?.throwIfAborted();
        const markup =
          math && (math.inline.length || math.display.length)
            ? (await import('@/lib/export/math')).renderMathMarkup(math)
            : undefined;
        signal?.throwIfAborted();

        const jobId = signal ? newId() : undefined;
        const cancel = () => {
          void invoke('export_cancel', { jobId }).catch(() => undefined);
        };
        // Repeat a cancel that arrived before the native job was registered.
        const registered = new Channel<null>();
        registered.onmessage = () => {
          if (signal?.aborted) cancel();
        };
        signal?.addEventListener('abort', cancel, { once: true });
        try {
          const path = await invoke<string>('export_write_notes', {
            request: {
              selection: { noteIds, options: { ...options, math: markup } },
              expected: { name, versions },
              destination,
              jobId,
            },
            registered,
          });
          return { ok: true, path };
        } finally {
          signal?.removeEventListener('abort', cancel);
        }
      },
    };
  },

  async writeAnki(deck, deckPrefix, destination) {
    const path = await invoke<string>('export_write_anki', {
      deck,
      options: { deckPrefix },
      destination,
    });
    return { ok: true, path };
  },

  async write(request) {
    const files = await Promise.all(
      request.files.map(async (file) => ({
        path: file.path,
        data: await encodeBlobBase64(file.contents),
      })),
    );
    return invoke<ExportResult>('export_write', {
      request: {
        format: request.format,
        destination: request.destination,
        zip: request.zip ?? false,
        suggestedName: request.suggestedName,
        files,
      },
    });
  },
};
