import { afterEach, expect, it, vi } from 'vitest';
import { library, exporter } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { indexPdfsCommand, openSearchHitCommand } from './pdfIndexCommands';
import { exportNotesCommand } from './exportCommands';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete library.indexPdf;
  delete library.pendingPdfs;
  memoryLibraryAdapter.reset();
});

it('serializes parsing, continues past a bad PDF and picks up files added during backfill', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  library.pendingPdfs = vi
    .fn<NonNullable<typeof library.pendingPdfs>>()
    .mockResolvedValueOnce([
      ['bad', 'x'],
      ['old', 'y'],
    ])
    .mockResolvedValueOnce([['new', 'z']]);
  const seen: string[] = [];
  library.indexPdf = async (id) => {
    seen.push(id);
    if (id === 'bad') throw new Error('bad document');
    if (id === 'old') await indexPdfsCommand();
  };
  const indexing = indexPdfsCommand();
  await vi.advanceTimersByTimeAsync(31);
  expect(seen).toEqual([]);
  await vi.runAllTimersAsync();
  await indexing;
  expect(seen).toEqual(['bad', 'old', 'new']);
});

it('opens the full reader for a note that was not already open', async () => {
  const note = memoryLibraryAdapter.seedNote({ title: 'Lecture' });
  useEditorStore.setState({ note: null });
  useUiStore.getState().selectNote(note.id);
  await memoryLibraryAdapter.upsertAttachment({
    id: 'deck',
    assetId: 'd'.repeat(64),
    noteId: note.id,
    name: 'Slides.pdf',
    createdAt: new Date().toISOString(),
    annotations: [],
    url: null,
    fetchedAt: null,
    importedAnnotationKeys: [],
  });
  await openSearchHitCommand({ id: note.id, pdfHit: { attachmentId: 'deck', page: 14 } });
  expect(useUiStore.getState().pdfReading).toMatchObject({
    attachment: { id: 'deck' },
    page: 14,
  });
});

it('exports the whole matching view, with page search and the displayed count', async () => {
  const rows = Array.from({ length: 205 }, (_, index) =>
    memoryLibraryAdapter.seedNote({ title: 'Lecture ' + index }),
  );
  useLibraryStore.setState({
    lastQuery: { text: 'energy', pdfPages: true, limit: 200 },
    totalNotes: 205,
  });
  const read = vi
    .spyOn(library, 'queryNotes')
    .mockResolvedValue(rows.map((note) => ({ ...note, snippet: '' })));
  const prepare = vi.spyOn(exporter, 'prepareNotes').mockResolvedValue(null);
  const options = { format: 'markdown', layout: 'combined', includeToc: false } as const;
  await exportNotesCommand('view', options);
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ text: 'energy', pdfPages: true, offset: 0, limit: 206 }),
  );
  expect(prepare.mock.calls[0]?.[0]).toEqual(rows.map((note) => note.id));
  useLibraryStore.setState({
    notes: [
      ...rows.map((note) => ({ ...note, snippet: '' })),
      { ...rows[0]!, id: 'related', snippet: '', semanticBlock: 0 },
    ],
    totalNotes: 206,
  });
  await exportNotesCommand('view', options);
  expect(prepare.mock.calls[1]?.[0]).toEqual(rows.map((note) => note.id));
  useLibraryStore.setState({ notes: [], totalNotes: 204 });
  expect(await exportNotesCommand('view', options)).toMatchObject({
    ok: false,
    code: 'conflict',
  });
  expect(prepare).toHaveBeenCalledTimes(2);
});

it('opens the actual passage from search and from Ask, and clears it on navigation', async () => {
  const anchor = { recordingId: 'lecture', offsetMs: 1200 };
  const note = memoryLibraryAdapter.seedNote({
    title: 'Lecture',
    doc: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Introduction' }] },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'The mechanism of photosynthesis' }],
        },
        {
          type: 'paragraph',
          attrs: { audioAnchor: anchor },
          content: [{ type: 'text', text: 'Explanation' }],
        },
      ],
    },
  });
  useUiStore.getState().selectNote(note.id);
  await openSearchHitCommand({
    id: note.id,
    semanticBlock: 0,
    updatedAt: note.updatedAt,
    snippet: 'The mechanism of photosynthesis',
  });
  expect(useUiStore.getState().passage).toEqual({ noteId: note.id, index: 1 });
  await openSearchHitCommand({ id: note.id, anchor });
  expect(useUiStore.getState().passage).toEqual({ noteId: note.id, index: 2 });
  useUiStore.getState().selectNote(null);
  expect(useUiStore.getState().passage).toBeNull();
});
