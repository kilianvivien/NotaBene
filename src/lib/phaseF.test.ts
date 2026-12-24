import { beforeEach, describe, expect, it, vi } from 'vitest';
import pkg from '../../package.json';
import readNoteFixture from '@/lib/mcp/fixtures/read-note.json';
import { startAgentBridge } from '@/lib/mcp/agentBridge';
import { exporter, library, mcp, storage } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { createCourseCommand, createSectionCommand } from '@/lib/commands';
import { TOOL_HANDLERS } from '@/lib/mcp/toolHandlers';
import { useEditorStore } from '@/lib/state/editorStore';
import { useMcpStore } from '@/lib/state/mcpStore';
import { useUiStore } from '@/lib/state/uiStore';
import type { CommandContext, CommandResult } from '@/lib/commands';
import { FlashcardDeckSchema, type Note } from '@/lib/schema';

const AGENT: CommandContext = { source: 'agent', agentName: 'contract-test' };
type Handler = (
  args: unknown,
  context: CommandContext,
) => Promise<CommandResult<unknown>>;

function call(method: keyof typeof TOOL_HANDLERS, args?: unknown) {
  return (TOOL_HANDLERS[method] as Handler)(args, AGENT);
}

async function createFixture() {
  const course = await createCourseCommand({ name: 'Calculus', professor: 'Noether' });
  if (!course.ok) throw new Error(course.message);
  const section = await createSectionCommand({
    courseId: course.value.id,
    name: 'Limits',
  });
  if (!section.ok) throw new Error(section.message);
  const note = await call('create_note', {
    title: 'Lecture one',
    courseId: course.value.id,
    sectionId: section.value.id,
    markdown: '# Limits\n\nA derivative is a limit.',
    tags: ['topic:calculus'],
  });
  if (!note.ok) throw new Error(note.message);
  return {
    course: course.value,
    section: section.value,
    note: note.value as Awaited<ReturnType<typeof library.getNote>> & {},
  };
}

beforeEach(() => {
  memoryLibraryAdapter.reset();
  useUiStore.setState({ agentBusy: false });
  useMcpStore.setState({
    activeRequests: 0,
    activities: [],
    error: null,
    setupResult: null,
  });
  vi.restoreAllMocks();
});

describe('Phase F MCP tool contracts', () => {
  it('reports live application state', async () => {
    const result = await call('get_app_state');
    expect(result.ok).toBe(true);
    // Read the version rather than pinning it, so a release bump does not
    // fail a test about the tool contract.
    if (result.ok)
      expect(result.value).toMatchObject({ appVersion: pkg.version, windowOpen: true });
    // The same fields, in order, as the server's own answer with the window
    // closed (`APP_STATE_FIELDS` in `src-tauri/src/mcp/native.rs`).
    if (result.ok)
      expect(Object.keys(result.value as object)).toEqual([
        'appVersion',
        'windowOpen',
        'openNoteId',
        'openNoteTitle',
        'saveState',
        'view',
        'selection',
        'openTaskId',
        'openTaskTitle',
        'notice',
      ]);
  });

  it('lists courses with their sections', async () => {
    const { course, section } = await createFixture();
    const result = await call('list_courses');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: course.id,
            sections: [expect.objectContaining({ id: section.id })],
          }),
        ]),
      );
    }
  });

  it('lists the existing tag taxonomy without changing it', async () => {
    await createFixture();
    const result = await call('list_tags');
    expect(result).toEqual({
      ok: true,
      value: [expect.objectContaining({ name: 'calculus', namespace: 'topic' })],
    });
  });

  it('validates list paging', async () => {
    const result = await call('list_notes', { limit: 0 });
    expect(result).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('searches with the same course and text grammar as the app', async () => {
    await createFixture();
    const result = await call('search_notes', {
      query: 'course:Calculus derivative',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual([expect.objectContaining({ title: 'Lecture one' })]);
    }
  });

  it('only adds local meaning matches when requested and keeps course scope', async () => {
    const { course } = await createFixture();
    const [row] = await library.queryNotes({});
    if (!row) throw new Error('Missing fixture');
    const semantic = vi.fn().mockResolvedValue([{ ...row, semanticBlock: 3 }]);
    library.semanticNotes = semantic;
    try {
      const query = 'course:Calculus velocity';
      expect(await call('search_notes', { query })).toMatchObject({
        ok: true,
        value: [],
      });
      expect(semantic).not.toHaveBeenCalled();
      expect(
        await call('search_notes', { query, semantic: true, limit: 1 }),
      ).toMatchObject({
        ok: true,
        value: [{ id: row.id, semanticBlock: 3 }],
      });
      expect(semantic).toHaveBeenCalledWith(
        expect.objectContaining({ courseId: course.id, text: 'velocity', limit: 1 }),
        undefined,
      );
    } finally {
      delete library.semanticNotes;
    }
  });

  it('reads Markdown, structured JSON, course, tags, and a revision token', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const result = await call('read_note', { noteId: note.id, format: 'both' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toMatchObject({
        id: note.id,
        updatedAt: note.updatedAt,
        markdown: expect.stringContaining('derivative'),
        doc: expect.objectContaining({ type: 'doc' }),
        course: expect.objectContaining({ name: 'Calculus' }),
        tags: [expect.objectContaining({ name: 'calculus' })],
      });
    }
  });

  it('matches the native read_note fixture for images, footnotes and empty blocks', async () => {
    const { note } = await createFixture();
    const { doc, images, markdown, blocks } = readNoteFixture;
    vi.spyOn(library, 'getNote').mockResolvedValue({ ...note, doc: doc as Note['doc'] });
    const both = await call('read_note', { noteId: note.id });
    expect(both).toMatchObject({ ok: true, value: { doc, images, markdown } });
    const indexed = await call('read_note', { noteId: note.id, format: 'blocks' });
    expect(indexed).toMatchObject({ ok: true, value: { images, blocks } });
  });

  it('reads indexed blocks and applies only targeted note patches', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const blocks = await call('read_note', { noteId: note.id, format: 'blocks' });
    expect(blocks).toMatchObject({
      ok: true,
      value: {
        updatedAt: note.updatedAt,
        blocks: [
          { index: 0, markdown: expect.stringContaining('Limits') },
          { index: 1, markdown: expect.stringContaining('derivative') },
        ],
      },
    });

    const patched = await call('update_note', {
      noteId: note.id,
      baseUpdatedAt: note.updatedAt,
      patches: [
        { index: 1, action: 'replace', markdown: 'A derivative is a local rate.' },
        { index: 2, action: 'insert', markdown: 'A final unchanged-size addition.' },
      ],
    });
    expect(patched.ok).toBe(true);
    if (!patched.ok) return;
    const result = patched.value as Note;
    expect(result.doc.content[0]).toEqual(note.doc.content[0]);
    expect(result.plainText).toContain('A derivative is a local rate.');
    expect(result.plainText).toContain('A final unchanged-size addition.');
  });

  it('rejects a malformed create payload without writing a note', async () => {
    const result = await call('create_note', {
      markdown: 'one representation',
      doc: { type: 'doc', content: [] },
    });
    expect(result).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(await library.queryNotes({ scope: 'all' })).toHaveLength(0);
  });

  it('copies a long note exactly and prepends only newly generated Markdown', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const longBody = Array.from(
      { length: 2_000 },
      (_, index) => `Paragraph ${index}: evidence that must remain unchanged.`,
    ).join('\n\n');
    const updated = await call('update_note', {
      noteId: note.id,
      baseUpdatedAt: note.updatedAt,
      markdown: longBody,
    });
    if (!updated.ok) throw new Error(updated.message);
    const source = updated.value as Note;

    const copied = await call('create_note', {
      title: 'Lecture one — summary copy',
      copyFrom: { noteId: source.id, baseUpdatedAt: source.updatedAt },
      prependMarkdown: '## Summary\n\nA concise overview.',
    });

    expect(copied.ok).toBe(true);
    if (!copied.ok) return;
    const result = copied.value as Note;
    expect(result.courseId).toBe(source.courseId);
    expect(result.tagIds).toEqual(source.tagIds);
    expect(result.plainText).toContain('A concise overview.');
    expect(result.plainText).toContain(
      'Paragraph 1999: evidence that must remain unchanged.',
    );
    expect(result.doc.content.slice(-source.doc.content.length)).toEqual(
      source.doc.content,
    );
  });

  it('versions an update as agent work and rejects a stale retry', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const result = await call('update_note', {
      noteId: note.id,
      baseUpdatedAt: note.updatedAt,
      markdown: 'Revised by an agent.',
    });
    expect(result.ok).toBe(true);

    const snapshots = await library.listSnapshots(note.id);
    expect(snapshots.at(0)?.cause).toBe('agent');

    const stale = await call('update_note', {
      noteId: note.id,
      baseUpdatedAt: '2020-01-01T00:00:00.000Z',
      title: 'Should not land',
    });
    expect(stale).toMatchObject({ ok: false, code: 'conflict' });
    expect((await library.getNote(note.id))?.title).toBe('Lecture one');
  });

  it('prepends Markdown to a long note without replacing its source document', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const originalContent = note.doc.content;

    const result = await call('update_note', {
      noteId: note.id,
      baseUpdatedAt: note.updatedAt,
      prependMarkdown: '## Summary\n\nThe important result.',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const updated = result.value as Note;
    expect(updated.plainText).toContain('The important result.');
    expect(updated.doc.content.slice(-originalContent.length)).toEqual(originalContent);
  });

  it('appends Markdown without making the caller resend the note', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');

    const result = await call('update_note', {
      noteId: note.id,
      baseUpdatedAt: note.updatedAt,
      appendMarkdown: '## Further reading\n\nChapter 3.',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const updated = result.value as Note;
    expect(updated.doc.content.slice(0, note.doc.content.length)).toEqual(
      note.doc.content,
    );
    expect(updated.plainText).toContain('Chapter 3.');
  });

  it('moves notes to recoverable Trash, lists them there, and restores them', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');

    const trashed = await call('trash_notes', {
      notes: [{ noteId: note.id, baseUpdatedAt: note.updatedAt }],
    });
    expect(trashed).toMatchObject({ ok: true, value: { changed: 1, failed: [] } });
    expect((await library.getNote(note.id))?.trashedAt).toBeTruthy();

    const listed = await call('list_notes', { scope: 'trashed' });
    expect(listed).toMatchObject({
      ok: true,
      value: [expect.objectContaining({ id: note.id, title: 'Lecture one' })],
    });

    const restored = await call('restore_notes', {
      notes: [{ noteId: note.id, baseUpdatedAt: note.updatedAt }],
    });
    expect(restored).toMatchObject({ ok: true, value: { changed: 1, failed: [] } });
    expect((await library.getNote(note.id))?.trashedAt).toBeNull();
  });

  it('merges in the requested order and only trashes sources after creating the result', async () => {
    const { course, note: first } = await createFixture();
    if (!first) throw new Error('fixture note missing');
    const secondResult = await call('create_note', {
      title: 'Lecture two',
      courseId: course.id,
      markdown: 'Continuity follows.',
    });
    if (!secondResult.ok) throw new Error(secondResult.message);
    const second = secondResult.value as NonNullable<
      Awaited<ReturnType<typeof library.getNote>>
    >;

    const merged = await call('merge_notes', {
      notes: [
        { noteId: second.id, baseUpdatedAt: second.updatedAt },
        { noteId: first.id, baseUpdatedAt: first.updatedAt },
      ],
      title: 'Combined lectures',
      sourceFate: 'trash',
    });
    expect(merged).toMatchObject({
      ok: true,
      value: expect.objectContaining({ title: 'Combined lectures', courseId: course.id }),
    });
    if (!merged.ok) return;
    const result = merged.value as NonNullable<
      Awaited<ReturnType<typeof library.getNote>>
    >;
    expect(result.plainText.indexOf('Lecture two')).toBeLessThan(
      result.plainText.indexOf('Lecture one'),
    );
    expect((await library.getNote(first.id))?.trashedAt).toBeTruthy();
    expect((await library.getNote(second.id))?.trashedAt).toBeTruthy();
  });

  it('refuses stale and permanently destructive note lifecycle requests', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    await expect(
      call('trash_notes', {
        notes: [{ noteId: note.id, baseUpdatedAt: '2020-01-01T00:00:00.000Z' }],
      }),
    ).resolves.toMatchObject({ ok: false, code: 'conflict' });
    expect((await library.getNote(note.id))?.trashedAt).toBeNull();
    expect(Object.keys(TOOL_HANDLERS)).not.toEqual(
      expect.arrayContaining(['empty_trash', 'purge_notes', 'delete_notes']),
    );
  });

  it('adds and renames tags through a versioned note update', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const current = await library.getNote(note.id);
    if (!current) throw new Error('fixture note missing');
    const existingTag = (await library.listTags())[0];
    if (!existingTag) throw new Error('fixture tag missing');

    const result = await call('manage_tags', {
      noteId: note.id,
      baseUpdatedAt: current.updatedAt,
      add: ['exam:midterm'],
      rename: [{ tagId: existingTag.id, name: 'analysis', namespace: 'topic' }],
    });
    expect(result.ok).toBe(true);
    expect(await library.listTags()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'analysis', namespace: 'topic' }),
        expect.objectContaining({ name: 'midterm', namespace: 'exam' }),
      ]),
    );
    expect((await library.listSnapshots(note.id)).at(0)?.cause).toBe('agent');
  });

  it('tags many notes in one call and answers with the count', async () => {
    const { note } = await createFixture();
    const other = await call('create_note', { title: 'Lecture two' });
    if (!other.ok) throw new Error('fixture failed');
    const second = other.value as Note;

    const result = await call('manage_tags', {
      notes: [
        { noteId: note.id, baseUpdatedAt: note.updatedAt },
        { noteId: second.id, baseUpdatedAt: second.updatedAt },
      ],
      add: ['exam:midterm'],
    });
    expect(result).toMatchObject({ ok: true, value: { changed: 2 } });
    const midterm = (await library.listTags()).find((tag) => tag.name === 'midterm');
    expect(midterm).toBeDefined();
    for (const id of [note.id, second.id]) {
      expect((await library.getNote(id))?.tagIds).toContain(midterm?.id);
    }
  });

  it('writes no note when one token in a bulk tag call is stale', async () => {
    const { note } = await createFixture();
    const other = await call('create_note', { title: 'Lecture two' });
    if (!other.ok) throw new Error('fixture failed');
    const second = other.value as Note;

    const result = await call('manage_tags', {
      notes: [
        { noteId: note.id, baseUpdatedAt: note.updatedAt },
        { noteId: second.id, baseUpdatedAt: '2020-01-01T00:00:00.000Z' },
      ],
      add: ['exam:midterm'],
    });
    expect(result).toMatchObject({ ok: false, code: 'conflict' });
    expect((await library.getNote(note.id))?.tagIds).toEqual(note.tagIds);
  });

  it('refuses a tag call that names neither a note nor a list', async () => {
    const result = await call('manage_tags', { add: ['revision'] });
    // The reason is in the message, which is the line a model reads.
    expect(result).toMatchObject({
      ok: false,
      code: 'invalid_input',
      message: expect.stringContaining('no notes to change'),
    });
  });

  it('refuses a note update that changes nothing, rather than writing a version', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const before = await library.listSnapshots(note.id);
    const result = await call('update_note', {
      noteId: note.id,
      baseUpdatedAt: note.updatedAt,
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'invalid_input',
      message: expect.stringContaining('nothing to change'),
    });
    expect(await library.listSnapshots(note.id)).toHaveLength(before.length);
  });

  it('renames a tag without naming notes, since a rename is global', async () => {
    await createFixture();
    const tag = (await library.listTags())[0];
    if (!tag) throw new Error('fixture tag missing');
    const result = await call('manage_tags', {
      rename: [{ tagId: tag.id, name: 'analysis', namespace: 'topic' }],
    });
    expect(result.ok).toBe(true);
    // The agent's form of the same rename.
    const again = await call('manage_tags', {
      notes: [],
      rename: [{ tagId: tag.id, name: 'analysis-2', namespace: 'topic' }],
    });
    expect(again.ok).toBe(true);
    const empty = await call('manage_tags', { notes: [], add: ['topic:x'] });
    expect(empty).toMatchObject({ ok: false, code: 'invalid_input' });
    // What GLM sent once `rename` was optional: nothing to do, which used to
    // succeed and let the run report a rename that never happened.
    const nothing = await call('manage_tags', { notes: [] });
    expect(nothing).toMatchObject({ ok: false, code: 'invalid_input' });
    expect((await library.listTags()).find((entry) => entry.id === tag.id)).toMatchObject(
      {
        name: 'analysis-2',
        namespace: 'topic',
      },
    );
  });

  it('archives and unarchives notes in one versioned call', async () => {
    const { note } = await createFixture();
    const archived = await call('archive_notes', {
      notes: [{ noteId: note.id, baseUpdatedAt: note.updatedAt }],
    });
    expect(archived).toMatchObject({ ok: true, value: { changed: 1 } });
    const after = await library.getNote(note.id);
    expect(after?.archived).toBe(true);

    const restored = await call('archive_notes', {
      notes: [{ noteId: note.id, baseUpdatedAt: after?.updatedAt }],
      archived: false,
    });
    expect(restored).toMatchObject({ ok: true });
    expect((await library.getNote(note.id))?.archived).toBe(false);
  });

  it('refuses to archive against a stale version token', async () => {
    const { note } = await createFixture();
    const result = await call('archive_notes', {
      notes: [{ noteId: note.id, baseUpdatedAt: '2020-01-01T00:00:00.000Z' }],
    });
    expect(result).toMatchObject({ ok: false, code: 'conflict' });
    expect((await library.getNote(note.id))?.archived).toBe(false);
  });

  it('validates course creation', async () => {
    const result = await call('create_course', { name: '' });
    expect(result).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('exports selected notes into the fixed managed Downloads folder', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const write = vi
      .spyOn(exporter, 'write')
      .mockResolvedValue({ ok: true, path: '/Downloads/NotaBene exports/lecture.md' });
    vi.spyOn(storage, 'exportsDir').mockResolvedValue('/Downloads/NotaBene exports');

    const result = await call('export_notes', {
      noteIds: [note.id],
      format: 'markdown',
      fileName: 'lecture.md',
      layout: 'combined',
      includeToc: false,
    });
    expect(result).toEqual({
      ok: true,
      value: '/Downloads/NotaBene exports/lecture.md',
    });
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: '/Downloads/NotaBene exports/lecture.md',
      }),
    );
  });

  it('rejects the deprecated arbitrary destination and path-like file names', async () => {
    const { note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const base = {
      noteIds: [note.id],
      format: 'markdown',
      layout: 'combined',
      includeToc: false,
    };

    await expect(
      call('export_notes', { ...base, destination: '/tmp/lecture.md' }),
    ).resolves.toMatchObject({ ok: false, message: expect.stringContaining('fileName') });
    await expect(
      call('export_notes', { ...base, fileName: '../lecture.md' }),
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('separator'),
    });
  });

  it('creates sections and moves notes with a versioned organize call', async () => {
    const { course, note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    const result = await call('organize', {
      createSection: { courseId: course.id, name: 'Revision' },
      moves: [
        {
          noteId: note.id,
          baseUpdatedAt: note.updatedAt,
          courseId: null,
          sectionId: null,
        },
      ],
    });
    expect(result.ok).toBe(true);
    expect((await library.getNote(note.id))?.courseId).toBeNull();
    expect(await library.listSections(course.id)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Revision' })]),
    );
    expect((await library.listSnapshots(note.id)).at(0)?.cause).toBe('agent');
  });

  it('moves notes into the section the same call creates, by "new" or by its name', async () => {
    const { course, note } = await createFixture();
    if (!note) throw new Error('fixture note missing');
    for (const [name, sectionId] of [
      ['Week 5', 'new'],
      ['Week 6', 'week 6'],
    ]) {
      const current = (await library.getNote(note.id))!;
      const result = await call('organize', {
        createSection: { courseId: course.id, name },
        moves: [
          {
            noteId: note.id,
            baseUpdatedAt: current.updatedAt,
            courseId: course.id,
            sectionId,
          },
        ],
      });
      expect(result.ok).toBe(true);
      const section = (await library.listSections(course.id)).find(
        (entry) => entry.name === name,
      );
      expect((await library.getNote(note.id))?.sectionId).toBe(section?.id);
    }
    // Without a section being created, a name is still not an id.
    const current = (await library.getNote(note.id))!;
    const refused = await call('organize', {
      moves: [
        {
          noteId: note.id,
          baseUpdatedAt: current.updatedAt,
          courseId: course.id,
          sectionId: 'Week 5',
        },
      ],
    });
    expect(refused).toMatchObject({ ok: false, code: 'not_found' });
  });
});

describe('Phase F activity accounting', () => {
  it('logs native calls without executing or answering them again', async () => {
    const execute = vi.spyOn(TOOL_HANDLERS, 'list_tags');
    const read = vi.spyOn(TOOL_HANDLERS, 'read_note');
    const respond = vi.spyOn(mcp, 'respond');
    // Include batch writes so a completion can never replay a mutation.
    const natives = [
      'define',
      'generate_flashcards',
      'synthesize_notes',
      'visualize_note',
      'review_lecture',

      'export_notes',
      'link_mentions',
      'merge_notes',
      'list_tasks',
      'list_versions',
      'read_version',
      'list_annotations',
      'read_attachment',
      'find_mentions',
      'find_related',
    ] as const;
    const others = natives.map((method) => vi.spyOn(TOOL_HANDLERS, method));
    vi.spyOn(mcp, 'onRequest').mockImplementation(async (receive) => {
      const request = { method: 'list_tags', args: null, client: { name: 'agent' } };
      receive({
        ...request,
        id: 'one',
        method: 'read_note',
        args: { noteId: 'n', title: 'Lecture one' },
        nativeOutcome: { ok: true },
      });
      for (const method of natives) {
        receive({
          ...request,
          id: method,
          method,
          args: null,
          nativeOutcome: { ok: true },
        });
      }
      receive({ ...request, id: 'two', nativeOutcome: { ok: false, error: 'failed' } });
      return () => {};
    });
    const stop = await startAgentBridge();
    stop();
    expect(execute).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    for (const other of others) expect(other).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
    const activities = useMcpStore.getState().activities;
    expect(activities).toHaveLength(natives.length + 2);
    expect(activities[0]).toMatchObject({
      agentName: 'agent',
      status: 'failed',
      error: 'failed',
    });
    expect(activities.at(-1)).toMatchObject({
      agentName: 'agent',
      status: 'succeeded',
      noteId: 'n',
      noteTitle: 'Lecture one',
    });
    for (const method of natives) {
      expect(activities.find((entry) => entry.method === method)).toMatchObject({
        status: 'succeeded',
      });
    }
    expect(useMcpStore.getState().activeRequests).toBe(0);
    expect(useUiStore.getState().agentBusy).toBe(false);
  });

  it('proposes a deck once, then applies the held edit without a second activity', async () => {
    const { note } = await createFixture();
    const study = await import('@/lib/commands/studyCommands');
    const propose = vi.spyOn(study, 'proposeFlashcardsCommand').mockResolvedValue({
      ok: true,
      value: FlashcardDeckSchema.parse({
        title: 'Limits',
        cards: [{ id: 'one', front: 'What?', back: 'A limit.' }],
      }),
    });
    let receive!: (request: Parameters<Parameters<typeof mcp.onRequest>[0]>[0]) => void;
    vi.spyOn(mcp, 'onRequest').mockImplementation(async (handler) => {
      receive = handler;
      return () => {};
    });
    const respond = vi.spyOn(mcp, 'respond').mockResolvedValue();
    const stop = await startAgentBridge();
    const target = { noteId: note.id, baseUpdatedAt: note.updatedAt };
    receive({
      id: 'proposal',
      method: 'study_propose',
      args: { tool: 'generate_flashcards', args: { noteIds: [note.id], target } },
    });
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith('proposal', {
        ok: true,
        result: expect.objectContaining({ cards: 1, deckTitle: 'Limits' }),
      }),
    );
    expect((await library.getNote(note.id))?.doc).toEqual(note.doc);
    const proposal = respond.mock.calls[0]![1] as { result: { blocks: unknown[] } };
    receive({
      id: 'apply',
      method: 'study_apply',
      args: {
        ...target,
        doc: { type: 'doc', content: [...note.doc.content, ...proposal.result.blocks] },
      },
    });
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith(
        'apply',
        expect.objectContaining({ ok: true }),
      ),
    );
    expect((await library.getNote(note.id))?.plainText).toContain('What?');
    expect(propose).toHaveBeenCalledOnce();
    expect(useMcpStore.getState().activities).toHaveLength(0);
    receive({
      id: 'complete',
      method: 'generate_flashcards',
      args: target,
      nativeOutcome: { ok: true },
    });
    expect(useMcpStore.getState().activities).toHaveLength(1);
    stop();
  });

  it('saves the held note for the server without logging a call', async () => {
    const { note } = await createFixture();
    await useEditorStore.getState().openNote(note.id);
    useEditorStore.getState().applyDoc({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'typed' }] }],
    });
    const respond = vi.spyOn(mcp, 'respond').mockResolvedValue();
    let receive!: (request: Parameters<Parameters<typeof mcp.onRequest>[0]>[0]) => void;
    vi.spyOn(mcp, 'onRequest').mockImplementation(async (handler) => {
      receive = handler;
      return () => {};
    });
    const stop = await startAgentBridge();
    receive({ id: 'f', method: 'flush_editor', args: { noteId: note.id } });
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith('f', { ok: true, result: null }),
    );
    stop();
    expect(useEditorStore.getState().saveState).toBe('saved');
    expect((await library.getNote(note.id))?.plainText).toBe('typed');
    expect(useMcpStore.getState().activities).toHaveLength(0);
    await useEditorStore.getState().closeNote();
  });

  it('keeps the busy indicator on until concurrent requests have all finished', () => {
    const store = useMcpStore.getState();
    store.beginActivity({ id: 'one', method: 'read_note', args: {} });
    store.beginActivity({ id: 'two', method: 'search_notes', args: {} });
    expect(useUiStore.getState().agentBusy).toBe(true);

    useMcpStore.getState().finishActivity('one', { ok: true });
    expect(useUiStore.getState().agentBusy).toBe(true);

    useMcpStore.getState().finishActivity('two', { ok: false, error: 'failed' });
    expect(useUiStore.getState().agentBusy).toBe(false);
    expect(useMcpStore.getState().activities.map((entry) => entry.status)).toEqual([
      'failed',
      'succeeded',
    ]);
  });
});
