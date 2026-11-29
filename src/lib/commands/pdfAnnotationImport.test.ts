/**
 * Highlights made elsewhere (plan §5 item 2), from the file to the library:
 * the real pdf.js on a written PDF, the real merge, the memory library.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assets } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { annotatedPdf } from '@/lib/pdf/fixtures/annotatedPdf';
import { addAttachmentCommand } from './assetCommands';
import { createNoteCommand } from './noteCommands';
import {
  importPdfAnnotationsCommand,
  replacePdfFileCommand,
  savePdfAnnotationsCommand,
} from './pdfAnnotationCommands';

vi.mock('@/lib/pdf/loadPdfjs', () => ({
  loadPdfjs: async () => import('pdfjs-dist/legacy/build/pdf.mjs'),
}));

// jsdom's Blob has no arrayBuffer(); serve the bytes the test wrote.
const bytesByAsset = new Map<string, Uint8Array>();
let nextFile: Uint8Array = annotatedPdf();

beforeEach(() => {
  vi.restoreAllMocks();
  memoryLibraryAdapter.reset();
  bytesByAsset.clear();
  nextFile = annotatedPdf();
  vi.spyOn(assets, 'get').mockImplementation(async (id: string) => {
    const bytes = bytesByAsset.get(id);
    return bytes
      ? ({ arrayBuffer: async () => bytes.slice().buffer } as unknown as Blob)
      : null;
  });
  const put = assets.put.bind(assets);
  vi.spyOn(assets, 'put').mockImplementation(async (blob: Blob) => {
    const stored = await put(blob);
    bytesByAsset.set(stored.id, nextFile);
    return stored;
  });
});

async function attached(file = annotatedPdf()) {
  const note = await createNoteCommand({ title: 'Reading' });
  if (!note.ok) throw new Error(note.message);
  nextFile = file;
  const added = await addAttachmentCommand(
    note.value.id,
    new File([`pdf-${Math.random()}`], 'paper.pdf', { type: 'application/pdf' }),
  );
  if (!added.ok) throw new Error(added.message);
  return added.value;
}

describe('importing a PDF’s own highlights', () => {
  it('imports them once, and a second import writes nothing', async () => {
    const attachment = await attached();
    const first = await importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    if (!first.ok) throw new Error(first.message);
    expect(first.value).toMatchObject({ added: 3, unreadable: 0 });
    expect(
      first.value.attachment.annotations.every((entry) => entry.origin === 'pdf'),
    ).toBe(true);

    const upsert = vi.spyOn(memoryLibraryAdapter, 'upsertAttachment');
    const second = await importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    expect(second).toMatchObject({
      ok: true,
      value: { added: 0, updated: 0, removed: 0 },
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('keeps the student’s edit and deletion across a refresh from a newer file', async () => {
    const attachment = await attached();
    const first = await importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    if (!first.ok) throw new Error(first.message);
    const [highlight, underline, sticky] = first.value.attachment.annotations;
    // Edit the highlight's note here, and delete the sticky note.
    const later = new Date(Date.parse(highlight!.updatedAt) + 1000).toISOString();
    const saved = await savePdfAnnotationsCommand(first.value.attachment, [
      { ...highlight!, comment: 'my own words', updatedAt: later },
      underline!,
    ]);
    if (!saved.ok) throw new Error(saved.message);

    // Preview changed the highlight's note and dropped the underline.
    nextFile = annotatedPdf({
      highlightNote: 'changed in Preview',
      withoutUnderline: true,
    });
    const refreshed = await replacePdfFileCommand(
      saved.value,
      new File(['newer'], 'paper.pdf', { type: 'application/pdf' }),
    );
    if (!refreshed.ok) throw new Error(refreshed.message);
    expect(refreshed.value).toMatchObject({
      added: 0,
      removed: 1,
      kept: 1,
      dismissed: 1,
    });
    const comments = refreshed.value.attachment.annotations.map((entry) => entry.comment);
    expect(comments).toEqual(['my own words']);
    expect(refreshed.value.attachment.annotations).toHaveLength(1);
    expect(sticky).toBeDefined();
  });

  it('refuses what is not a PDF', async () => {
    const note = await createNoteCommand({ title: 'Reading' });
    if (!note.ok) throw new Error(note.message);
    const added = await addAttachmentCommand(
      note.value.id,
      new File(['# hi'], 'notes.md', { type: 'text/markdown' }),
    );
    if (!added.ok) throw new Error(added.message);
    expect(
      await importPdfAnnotationsCommand(added.value.id, note.value.id),
    ).toMatchObject({
      ok: false,
      code: 'not_supported',
    });
  });
});
