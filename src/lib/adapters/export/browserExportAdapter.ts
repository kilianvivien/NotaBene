/** Browser exports render with the shared core and download one file. */
import { zipFiles } from '@/lib/archive/zip';
import { coreAnkiFileName, coreDeckToAnkiTsv, coreExportFiles } from '@/lib/core';
import { loadExportAssets } from '@/lib/export/assets';
import type { renderMathMarkup } from '@/lib/export/math';
import { memoryAssetAdapter } from '../assets/memoryAssetAdapter';
import { memoryLibraryAdapter } from '../library/memoryLibraryAdapter';
import type { ExportAdapter } from './ExportAdapter';

const NOTE_MIME = {
  markdown: 'text/markdown;charset=utf-8',
  html: 'text/html;charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

export const browserExportAdapter: ExportAdapter = {
  async prepareNotes(noteIds, options) {
    const notes = (
      await Promise.all(
        [...new Set(noteIds)].map((id) => memoryLibraryAdapter.getNote(id)),
      )
    ).filter((note) => note !== null);
    if (!notes.length) return null;

    const courses = await memoryLibraryAdapter.listCourses();
    const tags =
      options.format === 'markdown' ? await memoryLibraryAdapter.listTags() : [];
    const blobs = await loadExportAssets(notes, memoryAssetAdapter);
    const entries = new Map<string, { mime: string; bytes?: Uint8Array<ArrayBuffer> }>();
    for (const [id, blob] of blobs) {
      const bytes =
        options.format === 'markdown'
          ? undefined
          : new Uint8Array(await blob.arrayBuffer());
      entries.set(id, { mime: blob.type, bytes });
    }
    let math: ReturnType<typeof renderMathMarkup> | undefined;
    if (options.format === 'html') {
      const { collectMathExpressions, renderMathMarkup } =
        await import('@/lib/export/math');
      math = renderMathMarkup(collectMathExpressions(notes.map((note) => note.doc)));
    }
    const { name, files } = coreExportFiles(
      {
        options: { ...options, now: new Date().toISOString(), math },
        notes,
        courses,
        tags,
      },
      Object.fromEntries(entries),
    );

    return {
      name,
      write: async (destination, signal) => {
        const [first] = files;
        if (!first) return { ok: false, error: 'nothing to export' };
        let contents: Blob;
        if (files.length === 1 && 'bytes' in first) {
          contents = new Blob([first.bytes], { type: NOTE_MIME[options.format] });
        } else {
          const filesWithBytes = await Promise.all(
            files.map(async (file) => {
              if ('bytes' in file) return [file.path, file.bytes] as const;
              const blob = blobs.get(file.assetId);
              if (!blob) throw new Error('Export asset is missing');
              return [file.path, new Uint8Array(await blob.arrayBuffer())] as const;
            }),
          );
          contents = new Blob([await zipFiles(Object.fromEntries(filesWithBytes))], {
            type: 'application/zip',
          });
        }
        signal?.throwIfAborted();
        return this.write({
          format: options.format,
          files: [{ path: name, contents }],
          suggestedName: name,
          destination,
        });
      },
    };
  },

  async writeAnki(deck, deckPrefix, destination) {
    const name = coreAnkiFileName(deck);
    return this.write({
      format: 'anki',
      destination,
      suggestedName: name,
      files: [
        {
          path: name,
          contents: new Blob([coreDeckToAnkiTsv(deck, { deckPrefix })], {
            type: 'text/plain;charset=utf-8',
          }),
        },
      ],
    });
  },

  async write(request) {
    if (request.files.length === 0) return { ok: false, error: 'nothing to export' };
    if (request.files.length > 1 && !request.zip) {
      return { ok: false, error: 'multi-file export requires zip in the browser' };
    }
    const file = request.files[0];
    if (!file) return { ok: false, error: 'nothing to export' };
    download(
      file.contents,
      request.suggestedName ?? file.path.split('/').pop() ?? 'export',
    );
    return { ok: true };
  },
};
