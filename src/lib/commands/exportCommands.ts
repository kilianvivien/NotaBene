import { textResultCount, useLibraryStore } from '@/lib/state/libraryStore';
import { assets, dialog, exporter, library, type NoteExportFormat } from '@/lib/adapters';
import { loadExportAssets } from '@/lib/export/assets';
import type { ManuscriptExportOptions } from '@/lib/export/manuscript';
import { pdfImage } from '@/lib/export/pdfImages';
import { renderPdf } from '@/lib/export/renderPdf';
import i18n from '@/lib/i18n';
import { measureSince } from '@/lib/perf';
import { fail, ok, type CommandResult } from './types';

export interface NoteExportOptions {
  format: NoteExportFormat;
  layout: 'combined' | 'separate';
  includeToc: boolean;
  manuscript?: ManuscriptExportOptions;
  language?: string;
  /** Explicit output path for non-interactive callers such as MCP. When
   * omitted, the UI owns destination selection through the save panel. */
  destination?: string;
  signal?: AbortSignal;
}

function slug(value: string, fallback: string): string {
  const cleaned = value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .toLocaleLowerCase();
  return cleaned || fallback;
}

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)), { once: true });
    reader.addEventListener('error', () => reject(reader.error), { once: true });
    reader.readAsDataURL(blob);
  });
}

async function preparePdf(noteIds: string[], options: NoteExportOptions) {
  const notes = (
    await Promise.all([...new Set(noteIds)].map((id) => library.getNote(id)))
  ).filter((note) => note !== null);
  if (!notes.length) return null;

  const courses = await library.listCourses();
  const assetBlobs = await loadExportAssets(notes, assets);
  options.signal?.throwIfAborted();

  const urls = new Map<string, string>();
  for (const [id, blob] of assetBlobs) {
    const picture = await pdfImage(blob);
    options.signal?.throwIfAborted();
    if (picture) urls.set(id, await blobDataUrl(picture));
  }
  const metadata = new Map(
    notes.map((note) => [
      note.id,
      {
        course: courses.find((course) => course.id === note.courseId)?.name,
        updated: new Date(note.updatedAt).toLocaleDateString(options.language),
      },
    ]),
  );
  const first = notes[0];
  const baseName = notes.length === 1 && first ? slug(first.title, first.id) : 'notes';
  const name = `${baseName}.pdf`;
  const contents = await renderPdf(
    [
      notes,
      urls,
      metadata,
      {
        includeToc: options.includeToc,
        language: options.language,
        manuscript: options.manuscript,
      },
    ],
    options.signal,
  );
  return {
    name,
    write: (destination: string) =>
      exporter.write({
        format: 'pdf',
        destination,
        suggestedName: name,
        files: [{ path: name, contents }],
      }),
  };
}

export async function exportNotesCommand(
  selection: string[] | 'view',
  options: NoteExportOptions,
): Promise<CommandResult<string | undefined>> {
  const started = performance.now();
  const { format, layout, includeToc, language, manuscript, signal } = options;
  try {
    signal?.throwIfAborted();
    const state = useLibraryStore.getState();
    const { lastQuery } = state;
    const totalNotes = textResultCount(state);
    const noteIds =
      selection === 'view'
        ? (
            await library.queryNotes({ ...lastQuery, offset: 0, limit: totalNotes + 1 })
          ).map((note) => note.id)
        : selection;
    if (selection === 'view' && noteIds.length !== totalNotes)
      return fail('conflict', i18n.t('export.selectionChanged'));
    signal?.throwIfAborted();
    const prepared =
      format === 'pdf'
        ? await preparePdf(noteIds, options)
        : await exporter.prepareNotes(noteIds, {
            format,
            layout,
            includeToc,
            language,
            manuscript,
          });
    signal?.throwIfAborted();
    if (!prepared) return fail('not_found', 'No notes selected for export');

    const extension = prepared.name.endsWith('.zip')
      ? 'zip'
      : format === 'markdown'
        ? 'md'
        : format;
    const destination =
      options.destination ??
      (await dialog.saveFile({
        defaultPath: prepared.name,
        filters: [{ name: format.toUpperCase(), extensions: [extension] }],
      }));
    signal?.throwIfAborted();
    if (!destination) return fail('not_supported', 'Export cancelled');

    const result = await prepared.write(destination, signal);
    if (!result.ok) return fail('storage_failed', result.error ?? 'Export failed');
    measureSince('notabene-export', started, { format, notes: noteIds.length });
    return ok(result.path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (signal?.aborted || message === 'EXPORT_CANCELLED')
      return fail('cancelled', 'cancelled');
    if (message === 'EXPORT_SELECTION_CHANGED')
      return fail('conflict', i18n.t('export.selectionChanged'));
    return fail('storage_failed', message);
  }
}
