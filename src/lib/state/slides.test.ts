import { findBlock, openSearchHitCommand } from '@/lib/commands/pdfIndexCommands';
import { beforeEach, describe, expect, it } from 'vitest';
import { followLectureSlides } from '@/lib/slides/follow';
import { useLecturePlaybackStore } from './lecturePlaybackStore';
import { library } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { runAppCommand } from '@/lib/commands/appCommands';
import type { Attachment, Note } from '@/lib/schema';
import { useEditorStore } from './editorStore';
import { useSlidesStore, visibleSlide } from './slidesStore';
import { useUiStore } from './uiStore';

const ui = () => useUiStore.getState();
let note: Note;

async function attach(id: string, name: string, createdAt: string): Promise<Attachment> {
  const attachment: Attachment = {
    id,
    noteId: note.id,
    assetId: id.padEnd(64, 'a'),
    name,
    createdAt,
    annotations: [],
    url: null,
    fetchedAt: null,
    importedAnnotationKeys: [],
  };
  await memoryLibraryAdapter.upsertAttachment(attachment);
  return attachment;
}

beforeEach(async () => {
  memoryLibraryAdapter.reset();
  note = memoryLibraryAdapter.seedNote({ title: 'Lecture 4' });
  useEditorStore.setState({ note });
  useUiStore.setState({
    view: { kind: 'all' },
    selectedNoteId: note.id,
    inspectorVisible: false,
    focusMode: false,
    focusRestore: null,
    slides: null,
    slidePages: {},
    lastSlides: {},
  });
  await attach('old', 'Week 3.pdf', '2026-11-01T08:00:00.000Z');
  await attach('new', 'Week 4.PDF', '2026-11-08T08:00:00.000Z');
  await attach('audio', 'Week 4.m4a', '2026-11-09T08:00:00.000Z');
  await useSlidesStore.getState().load(note.id);
});

describe('slides beside the note', () => {
  it('opens the exact page of the matched attachment and ignores a stale hit', async () => {
    await openSearchHitCommand({
      id: note.id,
      pdfHit: { attachmentId: 'old', page: 14 },
    });
    expect(visibleSlide()).toMatchObject({ attachmentId: 'old', page: 14 });
    await openSearchHitCommand({
      id: note.id,
      pdfHit: { attachmentId: 'missing', page: 1 },
    });
    expect(visibleSlide()).toMatchObject({ attachmentId: 'old', page: 14 });
  });
  it('opens the newest PDF, then whichever was last shown, where it was left', async () => {
    await runAppCommand('slides.toggle');
    expect(visibleSlide()).toMatchObject({ attachmentId: 'new', page: 1 });
    ui().openSlides({ id: 'old', noteId: note.id });
    ui().setSlideCount('old', 10);
    ui().turnSlide(7);
    await runAppCommand('slides.toggle');
    expect(visibleSlide()).toBeNull();
    await runAppCommand('slides.toggle');
    expect(visibleSlide()).toMatchObject({ attachmentId: 'old', page: 7 });
  });

  it('says so when the note has no PDF', async () => {
    useSlidesStore.setState({ decks: [] });
    const result = await runAppCommand('slides.toggle');
    expect(result.ok).toBe(false);
    expect(visibleSlide()).toBeNull();
  });

  it('never turns past either end, nor before the file is open', async () => {
    await runAppCommand('slides.toggle');
    await runAppCommand('slides.next');
    expect(ui().slides?.page).toBe(1);
    ui().setSlideCount('new', 2);
    for (let press = 0; press < 4; press += 1) await runAppCommand('slides.next');
    expect(ui().slides?.page).toBe(2);
    for (let press = 0; press < 4; press += 1) await runAppCommand('slides.previous');
    expect(ui().slides?.page).toBe(1);
  });

  it('brings a page that no longer exists back inside the deck', () => {
    ui().openSlides({ id: 'new', noteId: note.id }, 40);
    ui().setSlideCount('new', 12);
    expect(ui().slides?.page).toBe(12);
    // A count arriving for a deck already swapped out changes nothing.
    ui().setSlideCount('old', 3);
    expect(ui().slides).toMatchObject({ page: 12, pages: 12 });
  });

  it('belongs to its note: elsewhere it is hidden, and back it is where it was', () => {
    ui().openSlides({ id: 'new', noteId: note.id }, 3);
    const other = memoryLibraryAdapter.seedNote({ title: 'Other' });
    useEditorStore.setState({ note: other });
    useUiStore.setState({ selectedNoteId: other.id });
    expect(visibleSlide()).toBeNull();
    // The inspector there is an ordinary inspector.
    ui().toggleInspector();
    expect(ui().inspectorVisible).toBe(true);
    useEditorStore.setState({ note });
    useUiStore.setState({ selectedNoteId: note.id });
    expect(visibleSlide()).toMatchObject({ attachmentId: 'new', page: 3 });
  });

  it('gives its place to the inspector when that is asked for', () => {
    ui().openSlides({ id: 'new', noteId: note.id });
    ui().toggleInspector();
    expect(ui()).toMatchObject({ slides: null, inspectorVisible: true });
    ui().openSlides({ id: 'new', noteId: note.id });
    ui().setInspectorTab('review');
    expect(ui()).toMatchObject({ slides: null, inspectorTab: 'review' });
  });

  it('is put away by concentration mode and given back', () => {
    ui().openSlides({ id: 'new', noteId: note.id }, 5);
    ui().setFocusMode(true);
    expect(visibleSlide()).toBeNull();
    ui().setFocusMode(false);
    expect(visibleSlide()).toMatchObject({ attachmentId: 'new', page: 5 });
  });

  it('knows an unread list from an empty one', async () => {
    expect(useSlidesStore.getState().loaded).toBe(true);
    const other = memoryLibraryAdapter.seedNote({ title: 'Other' });
    const reading = useSlidesStore.getState().load(other.id);
    expect(useSlidesStore.getState()).toMatchObject({ decks: [], loaded: false });
    await reading;
    expect(useSlidesStore.getState()).toMatchObject({ decks: [], loaded: true });
  });

  it('closes when its PDF is removed', async () => {
    ui().openSlides({ id: 'new', noteId: note.id });
    await library.deleteAttachment('new');
    await useSlidesStore.getState().load(note.id);
    expect(ui().slides).toBeNull();
    expect(useSlidesStore.getState().decks.map((deck) => deck.id)).toEqual(['old']);
  });
});

it('follows nested cues across decks and seeks, respecting manual turns until play', () => {
  const cue = (
    offsetMs: number,
    attachmentId: string,
    page: number,
    recordingId = 'audio',
  ) => ({
    type: 'paragraph',
    attrs: {
      audioAnchor: { recordingId, offsetMs },
      slideAnchor: { attachmentId, page },
    },
  });
  useEditorStore.setState({
    note: {
      ...note,
      doc: {
        type: 'doc',
        content: [
          cue(2000, 'old', 2),
          { type: 'blockquote', content: [cue(500, 'new', 3)] },
          cue(600, 'old', 9, 'unrelated'),
        ],
      },
    },
  });
  const player = useLecturePlaybackStore;
  const stop = followLectureSlides();
  try {
    player.setState({
      noteId: note.id,
      currentId: 'audio',
      playing: true,
      positionMs: 0,
    });
    expect(visibleSlide()).toBeNull();
    ui().openSlides({ id: 'new', noteId: note.id });
    ui().setSlideCount('new', 10);
    player.setState({ positionMs: 1000 });
    expect(visibleSlide()?.page).toBe(3);
    ui().turnSlide(5);
    player.setState({ positionMs: 2500 });
    expect(visibleSlide()?.page).toBe(5);
    player.setState({ playing: false });
    player.setState({ playing: true });
    expect(visibleSlide()).toMatchObject({ attachmentId: 'old', page: 2 });
    player.setState({ positionMs: 500 });
    expect(visibleSlide()).toMatchObject({ attachmentId: 'new', page: 3 });
  } finally {
    stop();
    player.setState({ playing: false, currentId: null, noteId: null });
  }
});

describe('the passage an answer referred to', () => {
  const block = (text: string, attrs?: Record<string, unknown>) => ({
    type: 'paragraph',
    ...(attrs && { attrs }),
    content: [{ type: 'text', text }],
  });
  const doc = (...content: ReturnType<typeof block>[]) => ({
    type: 'doc' as const,
    content,
  });
  const node = block('Demand barely moves when the price of insulin rises.');

  it('is found again after the note was edited around it, and in it', () => {
    expect(findBlock(doc(block('New'), block('Other'), node), { index: 1, node })).toBe(
      2,
    );
    expect(findBlock(doc(node, block('x'), node), { index: 2, node })).toBe(2);
    const edited = block('Demand barely moves when the price of insulin goes up.');
    expect(findBlock(doc(block('New'), edited), { index: 0, node })).toBe(1);
  });

  it('is not guessed once it is gone', () => {
    expect(findBlock(doc(block('Another subject altogether.')), { index: 0, node })).toBe(
      undefined,
    );
  });
});
