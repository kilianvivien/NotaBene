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
  updatePdfAnnotationsCommand,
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

/** A picked file: jsdom's `File` has no arrayBuffer() either. */
function picked(bytes: Uint8Array) {
  nextFile = bytes;
  const file = new File([`pdf-${Math.random()}`], 'paper.pdf', {
    type: 'application/pdf',
  });
  return Object.assign(file, { arrayBuffer: async () => bytes.slice().buffer });
}

const stored = async (noteId: string) =>
  (await memoryLibraryAdapter.listAttachments(noteId))[0]!;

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
    const refreshed = await replacePdfFileCommand(
      saved.value,
      picked(
        annotatedPdf({ highlightNote: 'changed in Preview', withoutUnderline: true }),
      ),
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

  it('recovers from a wrong copy once the right one is picked', async () => {
    const attachment = await attached();
    await importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    const wrong = await replacePdfFileCommand(
      attachment,
      picked(annotatedPdf({ blank: true })),
    );
    expect(wrong).toMatchObject({ ok: true, value: { removed: 3 } });
    const right = await replacePdfFileCommand(attachment, picked(annotatedPdf()));
    expect(right).toMatchObject({ ok: true, value: { added: 3, dismissed: 0 } });
    expect((await stored(attachment.noteId)).annotations).toHaveLength(3);
  });

  it('leaves the attachment alone when the newer copy cannot be read', async () => {
    const attachment = await attached();
    await importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    const before = await stored(attachment.noteId);
    const put = vi.mocked(assets.put);
    put.mockClear();
    const result = await replacePdfFileCommand(
      attachment,
      picked(new TextEncoder().encode('not a pdf')),
    );
    expect(result.ok).toBe(false);
    expect(await stored(attachment.noteId)).toEqual(before);
    expect(put).not.toHaveBeenCalled();
  });

  it('points at the newer copy even when its highlights are the same', async () => {
    const attachment = await attached();
    await importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    const same = await replacePdfFileCommand(attachment, picked(annotatedPdf()));
    expect(same).toMatchObject({ ok: true, value: { added: 0, removed: 0 } });
    expect((await stored(attachment.noteId)).assetId).not.toBe(attachment.assetId);
  });

  const mine = {
    id: 'mine',
    page: 1,
    rects: [{ x1: 0, y1: 0, x2: 1, y2: 1 }],
    text: 'mine',
    comment: '',
    color: 'yellow' as const,
    createdAt: '2026-11-29T09:00:00.000Z',
    updatedAt: '2026-11-29T09:00:00.000Z',
    origin: 'notabene' as const,
    externalKey: null,
    importedAt: null,
  };

  /** Holds the next read of the attachment's file until it is released. */
  function heldRead() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(assets.get).mockImplementationOnce(async (id: string) => {
      const bytes = bytesByAsset.get(id)!;
      await gate;
      return { arrayBuffer: async () => bytes.slice().buffer } as unknown as Blob;
    });
    return release;
  }

  it('keeps a highlight drawn while the file is being read', async () => {
    const attachment = await attached();
    const release = heldRead();
    const importing = importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    const drawn = await updatePdfAnnotationsCommand(
      attachment.id,
      attachment.noteId,
      (current) => [...current, mine],
    );
    expect(drawn.ok).toBe(true);
    release();
    expect(await importing).toMatchObject({ ok: true, value: { added: 3 } });
    const { annotations } = await stored(attachment.noteId);
    expect(annotations).toHaveLength(4);
    expect(annotations[0]!.id).toBe('mine');
  });

  it('keeps what was imported when the reader writes at the same moment', async () => {
    const attachment = await attached();
    // Two writes at once, neither having seen the other's result.
    await Promise.all([
      importPdfAnnotationsCommand(attachment.id, attachment.noteId),
      ...['one', 'two'].map((id) =>
        updatePdfAnnotationsCommand(attachment.id, attachment.noteId, (current) => [
          ...current,
          { ...mine, id },
        ]),
      ),
    ]);
    const after = await stored(attachment.noteId);
    expect(after.annotations).toHaveLength(5);
    expect(after.importedAnnotationKeys).toHaveLength(3);
  });

  it('refuses a read of a file that was replaced meanwhile', async () => {
    const attachment = await attached();
    const release = heldRead();
    const importing = importPdfAnnotationsCommand(attachment.id, attachment.noteId);
    await vi.waitFor(() => expect(assets.get).toHaveBeenCalled());
    await replacePdfFileCommand(attachment, picked(annotatedPdf({ blank: true })));
    release();
    expect(await importing).toMatchObject({ ok: false, code: 'conflict' });
    expect((await stored(attachment.noteId)).annotations).toEqual([]);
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
