import { beforeEach, expect, it } from 'vitest';
import { docToMarkdown } from '@/editor/markdown';
import { memoryLibraryAdapter as library } from '@/lib/adapters/library/memoryLibraryAdapter';
import { AttachmentSchema, createNote, type DocNode } from '@/lib/schema';
import { lectureMoment } from './lectureMoment';
import { gatherAskSourcesCommand } from './retrievalCommands';
import type { LibraryAdapter } from '@/lib/adapters/library/LibraryAdapter';

const paragraph = (text: string, attrs?: DocNode['attrs']): DocNode => ({
  type: 'paragraph',
  attrs,
  content: [{ type: 'text', text }],
});
const cue = (offsetMs: number, page?: number, recordingId = 'audio') =>
  paragraph('notes', {
    audioAnchor: { recordingId, offsetMs },
    slideAnchor: page ? { attachmentId: 'deck', page } : null,
  });
const lecture = () =>
  createNote({
    id: 'lecture',
    title: 'Lecture',
    courseId: 'math',
    doc: {
      type: 'doc',
      content: [
        cue(63000, 9),
        cue(55000, 7),
        cue(60000, 12, 'other'),
        cue(3000, 1),
        { ...paragraph('Transcript'), type: 'heading', attrs: { level: 2 } },
        paragraph('5:00 English'),
        cue(62000),
      ],
    },
  });

beforeEach(async () => {
  library.reset();
  for (const [id, noteId, assetId] of [
    ['deck', 'lecture', 'pdf'],
    ['audio', 'lecture', 'wav'],
    ['copy', 'transcript', 'wav'],
  ]) {
    await library.upsertAttachment(
      AttachmentSchema.parse({
        id,
        noteId,
        assetId,
        name: id,
        createdAt: new Date().toISOString(),
      }),
    );
  }
});

it('packs and cites the last slide at the matched time without editing the note', async () => {
  const note = lecture();
  await library.upsertNote(note);
  await library.upsertNote(createNote({ id: 'anchor' }));
  const row = (await library.queryNotes({ scope: 'live' })).find(
    (n) => n.id === note.id,
  )!;
  const reader: LibraryAdapter = library;
  reader.semanticNotes = async () => [{ ...row, semanticBlock: 7 }];
  try {
    const result = await gatherAskSourcesCommand({
      scope: 'library',
      anchorNoteId: 'anchor',
      question: 'How does gravity work?',
    });
    if (!result.ok) throw new Error(result.message);
    const source = result.value.sources[1]!;
    expect(source.moment).toMatchObject({ time: '1:02', page: 7 });
    expect(docToMarkdown(source.doc)).toContain('Transcript 1:02, slide 7');
    expect((await library.getNote(note.id))?.doc).toEqual(note.doc);
  } finally {
    delete reader.semanticNotes;
  }
});

it('keeps only the time when the deck is gone or a later cue clears it', async () => {
  const note = lecture();
  note.doc.content.unshift(cue(61000));
  expect((await lectureMoment(note, 8, undefined)).moment?.page).toBeUndefined();
  await library.deleteAttachment('deck');
  expect((await lectureMoment(lecture(), 7, undefined)).moment).toMatchObject({
    time: '1:02',
  });
  expect((await lectureMoment(lecture(), 1, undefined)).moment).toBeUndefined();
});

it('maps a standalone transcript by audio asset and respects the parent course', async () => {
  await library.upsertNote(lecture());
  const first = paragraph('Transcript of ');
  first.content!.push({
    type: 'wikiLink',
    attrs: { noteId: 'lecture', label: 'Lecture' },
  });
  const note = createNote({
    id: 'transcript',
    doc: { type: 'doc', content: [first, cue(62000, undefined, 'copy')] },
  });
  expect((await lectureMoment(note, 2, 'math')).moment).toEqual({
    time: '1:02',
    page: 7,
    anchor: { recordingId: 'copy', offsetMs: 62000 },
  });
  expect((await lectureMoment(note, 2, 'other')).moment).toMatchObject({ time: '1:02' });
});
