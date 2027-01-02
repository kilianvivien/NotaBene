import { beforeEach, describe, expect, it, vi } from 'vitest';
import { undoNoteCommand, redoNoteCommand } from './historyCommands';
import { executeToolHandler } from '@/lib/mcp/toolHandlers';
import { useEditorStore } from '@/lib/state/editorStore';
import { library, mcp } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import {
  AgentRunRecordSchema,
  emptyDoc,
  type AgentPlan,
  type AgentRunRecord,
  type AgentScope,
  type AgentToolName,
} from '@/lib/schema';
import { useAgentStore } from '@/lib/state/agentStore';
import { createNoteCommand, trashNoteCommand, updateNoteCommand } from './noteCommands';
import { createTaskCommand, updateTaskCommand } from './taskCommands';
import {
  executeAgentTool,
  finalizeAgentPlan,
  missingSuccessfulPlanTools,
  planNeedsReview,
  requiredScopeForPlan,
  undoAgentRunCommand,
} from './agentCommands';

function run(scope: AgentScope): AgentRunRecord {
  return {
    id: `agent-test-${Math.random()}`,
    instruction: 'Test the agent command boundary.',
    scope,
    plan: {
      summary: 'Test plan',
      noteReferences: [],
      steps: [
        { description: 'Use a public tool', expectedTools: ['read_note'], noteIds: [] },
      ],
    },
    budget: { tokenCeiling: 10_000, toolCallCeiling: 4, wallClockMs: 10_000 },
    status: 'running',
    calls: [],
    touchedNotes: [],
    undoJournal: {
      notesBefore: [],
      createdNoteIds: [],
      createdCourses: [],
      createdSections: [],
      createdTagIds: [],
      tagsBeforeRename: [],
    },
    tokensUsed: 0,
    startedAt: new Date().toISOString(),
    completedAt: null,
  };
}

beforeEach(() => {
  memoryLibraryAdapter.reset();
  localStorage.clear();
  useAgentStore.setState({ runs: [], activeRunId: null });
});

describe('agent command boundary', () => {
  it('scopes native reads and only retries an explicitly deferred write in the editor', async () => {
    const created = await createNoteCommand({ title: 'Before' });
    if (!created.ok) throw new Error('fixture failed');
    const { id, updatedAt } = created.value;
    const record = run({ kind: 'selection', noteIds: [id] });
    const other = await createNoteCommand({ title: 'Outside the scope' });
    if (!other.ok) throw new Error(other.message);
    const outside = other.value.id;
    const signal = new AbortController().signal;
    const read = vi
      .fn()
      .mockResolvedValue({ ok: true, value: [{ id }, { id: 'outside' }] });
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error('lost receipt'))
      .mockResolvedValueOnce(null);
    const args = { noteId: id, baseUpdatedAt: updatedAt, title: 'After' };
    vi.stubEnv('VITE_AGENT_LOOP', 'rust');
    try {
      Object.assign(mcp, { readForAgent: read, writeForAgent: write });
      expect(
        await executeAgentTool(record, 'read_note', { noteId: outside }, signal),
      ).toMatchObject({ ok: false, code: 'scope_denied' });
      // A mistyped id is not a wider scope: the run goes on, and is told how.
      expect(
        await executeAgentTool(record, 'read_note', { noteId: 'Lab safety' }, signal),
      ).toMatchObject({
        ok: false,
        code: 'not_found',
        next: expect.stringContaining('search_notes'),
      });
      expect(read).not.toHaveBeenCalled();
      expect(await executeAgentTool(record, 'list_notes', {}, signal)).toEqual({
        ok: true,
        value: [{ id }],
      });
      expect(read).toHaveBeenCalledOnce();
      expect(await executeAgentTool(record, 'update_note', args, signal)).toMatchObject({
        ok: false,
        code: 'storage_failed',
      });
      expect(write).toHaveBeenCalledWith('update_note', args, record.id);
      expect((await library.getNote(id))?.title).toBe('Before');
      expect(await executeAgentTool(record, 'update_note', args, signal)).toMatchObject({
        ok: true,
      });
      expect((await library.getNote(id))?.title).toBe('After');
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      delete mcp.readForAgent;
      delete mcp.writeForAgent;
      vi.unstubAllEnvs();
    }
  });

  it('does not start an editor write after Stop during native lease routing', async () => {
    const created = await createNoteCommand({ title: 'Before' });
    if (!created.ok) throw new Error(created.message);
    const { id, updatedAt } = created.value;
    const record = run({ kind: 'selection', noteIds: [id] });
    const controller = new AbortController();
    vi.stubEnv('VITE_AGENT_LOOP', 'rust');
    try {
      mcp.writeForAgent = async () => {
        controller.abort();
        return null;
      };
      const outcome = await executeAgentTool(
        record,
        'update_note',
        { noteId: id, baseUpdatedAt: updatedAt, title: 'After' },
        controller.signal,
      );
      expect(outcome).toMatchObject({ ok: false, code: 'cancelled' });
      expect((await library.getNote(id))?.title).toBe('Before');
      expect(record.touchedNotes).toHaveLength(0);
      expect(record.undoJournal.notesBefore).toEqual([]);
    } finally {
      delete mcp.writeForAgent;
      vi.unstubAllEnvs();
    }
  });

  it('keeps a native write committed just before Stop in whole-run Undo', async () => {
    const created = await createNoteCommand({ title: 'Before' });
    if (!created.ok) throw new Error(created.message);
    const { id, updatedAt } = created.value;
    const record = run({ kind: 'selection', noteIds: [id] });
    const controller = new AbortController();
    vi.stubEnv('VITE_AGENT_LOOP', 'rust');
    try {
      mcp.writeForAgent = async (_tool, args, agentRunId) => {
        const receipt = await executeToolHandler('update_note', args, {
          source: 'agent',
          agentRunId,
        });
        controller.abort();
        return receipt;
      };
      const outcome = await executeAgentTool(
        record,
        'update_note',
        { noteId: id, baseUpdatedAt: updatedAt, title: 'After' },
        controller.signal,
      );
      expect(outcome.ok).toBe(true);
      expect((await library.getNote(id))?.title).toBe('After');
      const snapshot = await library.getSnapshot(record.touchedNotes[0]!.snapshotId!);
      expect(snapshot?.runId).toBe(record.id);
      record.status = 'cancelled';
      useAgentStore.getState().putRun(record);
      expect((await undoAgentRunCommand(record.id)).ok).toBe(true);
      expect((await library.getNote(id))?.title).toBe('Before');
    } finally {
      delete mcp.writeForAgent;
      vi.unstubAllEnvs();
    }
  });

  it('keeps follow-up linkage compatible with the persisted run schema', () => {
    const parent = run({ kind: 'library' });
    const parsed = AgentRunRecordSchema.parse({
      ...parent,
      id: 'follow-up-run',
      parentRunId: parent.id,
      instruction: 'Make it shorter.',
    });

    expect(parsed.parentRunId).toBe(parent.id);
  });

  it('loads run journals written before structured note references existed', () => {
    const legacy = run({ kind: 'library' });
    const parsed = AgentRunRecordSchema.parse({
      ...legacy,
      plan: {
        summary: 'Legacy plan',
        steps: [{ description: 'Inspect', expectedTools: ['list_notes'] }],
      },
    });
    expect(parsed.plan).toMatchObject({
      noteReferences: [],
      steps: [{ noteIds: [] }],
    });
  });

  it('keeps note ids structured and replaces them with trusted titles in prose', () => {
    const noteId = 'MjBv0HBQ0PLp';
    const plan = finalizeAgentPlan(
      {
        summary: `Move ${noteId}`,
        steps: [
          {
            description: `Read note ${noteId}`,
            expectedTools: ['read_note'],
            noteIds: [noteId],
          },
        ],
      },
      [{ noteId, title: 'Synthèse : Canicule' }],
    );

    expect(JSON.stringify([plan.summary, plan.steps[0]?.description])).not.toContain(
      noteId,
    );
    expect(plan).toMatchObject({
      summary: 'Move Synthèse : Canicule',
      noteReferences: [{ noteId, title: 'Synthèse : Canicule' }],
      steps: [{ noteIds: [noteId] }],
    });
  });

  it('requires library scope before reviewing a plan that creates a course', () => {
    const record = run({ kind: 'selection', noteIds: ['note-1'] });
    record.plan.steps[0] = {
      description: 'Create Environment',
      expectedTools: ['create_course'],
      noteIds: [],
    };
    expect(requiredScopeForPlan(record.plan)).toBe('library');
  });

  it('does not consider a plan complete until every promised tool succeeded', () => {
    const record = run({ kind: 'library' });
    record.plan.steps = [
      {
        description: 'Create and file',
        expectedTools: ['create_course', 'organize'],
        noteIds: [],
      },
    ];
    record.calls = [
      {
        id: 'failed-course',
        tool: 'create_course',
        arguments: { name: 'Environment' },
        rationale: 'Create it.',
        status: 'failed',
        error: 'denied',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
      {
        id: 'filed',
        tool: 'organize',
        arguments: {},
        rationale: 'File it.',
        status: 'succeeded',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
    ];

    expect(missingSuccessfulPlanTools(record.plan, record.calls)).toEqual([
      'create_course',
    ]);
  });

  it('treats repeated planned tool names as capabilities, not call counts', () => {
    const record = run({ kind: 'library' });
    record.plan.steps = [
      {
        description: 'Check the note.',
        expectedTools: ['read_note'],
        noteIds: [],
      },
      {
        description: 'Use what was checked.',
        expectedTools: ['read_note', 'create_note'],
        noteIds: [],
      },
    ];
    record.calls = [
      {
        id: 'read-once',
        tool: 'read_note',
        arguments: { noteId: 'note-1' },
        rationale: 'Check it once.',
        status: 'succeeded',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
      {
        id: 'create-once',
        tool: 'create_note',
        arguments: { title: 'Copy' },
        rationale: 'Create the result.',
        status: 'succeeded',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
    ];

    expect(missingSuccessfulPlanTools(record.plan, record.calls)).toEqual([]);
  });

  it('lets the model correct a section array without widening course scope', async () => {
    const record = run({ kind: 'course', courseId: 'c' });
    const signal = new AbortController().signal;
    const section = { courseId: 'c', name: 'Week 1' };
    await expect(
      executeAgentTool(record, 'organize', { createSection: [section] }, signal),
    ).resolves.toMatchObject({ ok: false, code: 'invalid_input' });
    await expect(
      executeAgentTool(
        record,
        'organize',
        { createSection: { ...section, courseId: 'other' } },
        signal,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'scope_denied' });
  });

  it('rejects notes and global structures outside a selected-note scope', async () => {
    const first = await createNoteCommand({ title: 'In scope' });
    const second = await createNoteCommand({ title: 'Outside' });
    if (!first.ok || !second.ok) throw new Error('fixture failed');
    const record = run({ kind: 'selection', noteIds: [first.value.id] });
    const signal = new AbortController().signal;

    await expect(
      executeAgentTool(record, 'read_note', { noteId: second.value.id }, signal),
    ).resolves.toMatchObject({ ok: false, code: 'scope_denied' });
    await expect(
      executeAgentTool(record, 'create_course', { name: 'Not allowed' }, signal),
    ).resolves.toMatchObject({ ok: false, code: 'scope_denied' });
    await expect(
      executeAgentTool(
        record,
        'create_note',
        {
          copyFrom: {
            noteId: second.value.id,
            baseUpdatedAt: second.value.updatedAt,
          },
        },
        signal,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'scope_denied' });
  });

  it('checks every note in a bulk call against the scope, in either shape', async () => {
    const inside = await createNoteCommand({ title: 'In scope' });
    const outside = await createNoteCommand({ title: 'Outside' });
    if (!inside.ok || !outside.ok) throw new Error('fixture failed');
    const record = run({ kind: 'selection', noteIds: [inside.value.id] });
    const signal = new AbortController().signal;

    await expect(
      executeAgentTool(
        record,
        'archive_notes',
        {
          notes: [
            { noteId: inside.value.id, baseUpdatedAt: inside.value.updatedAt },
            { noteId: outside.value.id, baseUpdatedAt: outside.value.updatedAt },
          ],
        },
        signal,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'scope_denied' });

    // The list form of manage_tags must not be a way around the check the
    // single-note form has always had.
    await expect(
      executeAgentTool(
        record,
        'manage_tags',
        {
          notes: [{ noteId: outside.value.id, baseUpdatedAt: outside.value.updatedAt }],
          add: ['revision'],
        },
        signal,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'scope_denied' });
  });

  it('journals every note of a bulk tag write, so one undo puts them all back', async () => {
    const first = await createNoteCommand({ title: 'First' });
    const second = await createNoteCommand({ title: 'Second' });
    if (!first.ok || !second.ok) throw new Error('fixture failed');
    const record = run({ kind: 'library' });

    const tagged = await executeAgentTool(
      record,
      'manage_tags',
      {
        notes: [
          { noteId: first.value.id, baseUpdatedAt: first.value.updatedAt },
          { noteId: second.value.id, baseUpdatedAt: second.value.updatedAt },
        ],
        add: ['exam:final'],
      },
      new AbortController().signal,
    );
    expect(tagged).toMatchObject({ ok: true, value: { changed: 2 } });
    expect((await library.getNote(first.value.id))?.tagIds).toHaveLength(1);
    expect((await library.getNote(second.value.id))?.tagIds).toHaveLength(1);
    expect(record.undoJournal.notesBefore).toHaveLength(2);

    record.status = 'completed';
    useAgentStore.getState().putRun(record);
    expect((await undoAgentRunCommand(record.id)).ok).toBe(true);
    expect((await library.getNote(first.value.id))?.tagIds).toEqual([]);
    expect((await library.getNote(second.value.id))?.tagIds).toEqual([]);
  });

  it('shares one ordered history across typing, AI and a grouped run, and stops ⌘Z at an agent', async () => {
    const note = memoryLibraryAdapter.seedNote({ title: 'Original' });
    const id = note.id;
    const editor = useEditorStore.getState();
    await editor.openNote(id);
    try {
      editor.setTitle('Typed');
      expect(
        (await updateNoteCommand({ noteId: id, title: 'AI' }, { source: 'ai' })).ok,
      ).toBe(true);
      const record = run({ kind: 'library' });
      for (const title of ['First tool', 'Last tool']) {
        const current = (await library.getNote(id))!;
        expect(
          (
            await executeAgentTool(
              record,
              'update_note',
              { noteId: id, title, baseUpdatedAt: current.updatedAt },
              new AbortController().signal,
            )
          ).ok,
        ).toBe(true);
      }
      useAgentStore.getState().putRun({ ...record, status: 'completed' });
      // ⌘Z undoes only the student's own edits: the run is the run's undo.
      expect(await undoNoteCommand(id)).toMatchObject({
        ok: false,
        details: { agentChange: true },
      });
      expect((await library.getNote(id))?.title).toBe('Last tool');
      expect((await undoAgentRunCommand(record.id)).ok).toBe(true);
      expect(useEditorStore.getState().note?.title).toBe('AI');
      let revision = useEditorStore.getState().note!.updatedAt;
      for (const title of ['Typed', 'Original']) {
        expect((await undoNoteCommand(id)).ok).toBe(true);
        const current = (await library.getNote(id))!;
        expect(current.title).toBe(title);
        expect(current.updatedAt > revision).toBe(true);
        expect(useEditorStore.getState().note).toEqual(current);
        revision = current.updatedAt;
      }
      for (const title of ['Typed', 'AI', 'Last tool']) {
        expect((await redoNoteCommand(id)).ok).toBe(true);
        expect(useEditorStore.getState().note?.title).toBe(title);
      }
      const last = (await library.getNote(id))!;
      const external = await executeToolHandler(
        'update_note',
        {
          noteId: id,
          title: 'MCP',
          markdown: 'External body',
          baseUpdatedAt: last.updatedAt,
        },
        { source: 'agent', agentName: 'test' },
      );
      expect(external.ok).toBe(true);
      expect(useEditorStore.getState().note?.plainText).toBe('External body');
      expect(await undoNoteCommand(id)).toMatchObject({
        details: { agentChange: true },
      });
      editor.setTitle('New branch');
      await editor.flush();
      expect((await undoNoteCommand(id)).ok).toBe(true);
      expect((await library.getNote(id))?.title).toBe('MCP');
      expect(await undoNoteCommand(id)).toMatchObject({
        details: { agentChange: true },
      });
    } finally {
      await editor.closeNote();
    }
  });

  it('lets ⌘Z take back a run the student undid and then redid', async () => {
    const note = memoryLibraryAdapter.seedNote({ title: 'Before' });
    const record = run({ kind: 'library' });
    expect(
      (
        await executeAgentTool(
          record,
          'update_note',
          { noteId: note.id, title: 'Run', baseUpdatedAt: note.updatedAt },
          new AbortController().signal,
        )
      ).ok,
    ).toBe(true);
    useAgentStore.getState().putRun({ ...record, status: 'completed' });
    expect((await undoAgentRunCommand(record.id)).ok).toBe(true);
    expect((await redoNoteCommand(note.id)).ok).toBe(true);
    expect((await library.getNote(note.id))?.title).toBe('Run');
    // The redo was the student's; their ⌘Z undoes it again.
    expect((await undoNoteCommand(note.id)).ok).toBe(true);
    expect((await library.getNote(note.id))?.title).toBe('Before');
  });

  it('refuses to undo a run with another agent’s edit on top', async () => {
    const note = memoryLibraryAdapter.seedNote({ title: 'Before' });
    const record = run({ kind: 'library' });
    expect(
      (
        await executeAgentTool(
          record,
          'update_note',
          { noteId: note.id, title: 'Run', baseUpdatedAt: note.updatedAt },
          new AbortController().signal,
        )
      ).ok,
    ).toBe(true);
    useAgentStore.getState().putRun({ ...record, status: 'completed' });
    const last = (await library.getNote(note.id))!;
    expect(
      (
        await executeToolHandler(
          'update_note',
          { noteId: note.id, title: 'MCP', baseUpdatedAt: last.updatedAt },
          { source: 'agent', agentName: 'test' },
        )
      ).ok,
    ).toBe(true);
    expect(await undoAgentRunCommand(record.id)).toMatchObject({
      ok: false,
      code: 'conflict',
    });
    expect((await library.getNote(note.id))?.title).toBe('MCP');
  });

  it('uses the linked version after reopening and can redo that undo', async () => {
    const note = memoryLibraryAdapter.seedNote({ title: 'Before' });
    const record = run({ kind: 'library' });
    const result = await executeAgentTool(
      record,
      'update_note',
      { noteId: note.id, title: 'Run', baseUpdatedAt: note.updatedAt },
      new AbortController().signal,
    );
    expect(result.ok).toBe(true);
    useAgentStore.getState().putRun({ ...record, status: 'completed' });
    await library.importLibrary(await library.exportLibrary(), 'replace');
    expect((await undoAgentRunCommand(record.id)).ok).toBe(true);
    expect((await library.getNote(note.id))?.title).toBe('Before');
    expect((await redoNoteCommand(note.id)).ok).toBe(true);
    expect((await library.getNote(note.id))?.title).toBe('Run');
  });

  it('links the first pre-edit snapshot to the run and restores it as one undo', async () => {
    const created = await createNoteCommand({ title: 'Original', doc: emptyDoc() });
    if (!created.ok) throw new Error(created.message);
    const record = run({ kind: 'selection', noteIds: [created.value.id] });

    const changed = await executeAgentTool(
      record,
      'update_note',
      {
        noteId: created.value.id,
        baseUpdatedAt: created.value.updatedAt,
        title: 'Changed by agent',
        markdown: 'Agent text',
      },
      new AbortController().signal,
    );
    expect(changed.ok).toBe(true);
    expect(record.touchedNotes).toHaveLength(1);
    const snapshotId = record.touchedNotes[0]?.snapshotId;
    expect(snapshotId).toBeTruthy();
    expect((await library.getSnapshot(snapshotId!))?.runId).toBe(record.id);

    record.status = 'completed';
    useAgentStore.getState().putRun(record);
    const undone = await undoAgentRunCommand(record.id);
    expect(undone.ok).toBe(true);
    expect(await library.getNote(created.value.id)).toMatchObject({
      title: 'Original',
      plainText: '',
    });
    expect(useAgentStore.getState().runs[0]?.status).toBe('undone');
  });

  it('archives created notes and removes their created tags on whole-run undo', async () => {
    const record = run({ kind: 'library' });
    const created = await executeAgentTool(
      record,
      'create_note',
      { title: 'Agent output', markdown: 'A result', tags: ['exam:review'] },
      new AbortController().signal,
    );
    expect(created.ok).toBe(true);
    if (!created.ok || typeof created.value !== 'object' || created.value === null)
      return;
    const noteId = (created.value as { id: string }).id;
    expect(record.undoJournal.createdTagIds).toHaveLength(1);

    record.status = 'completed';
    useAgentStore.getState().putRun(record);
    await expect(undoAgentRunCommand(record.id)).resolves.toMatchObject({ ok: true });
    expect((await library.getNote(noteId))?.archived).toBe(true);
    expect(await library.listTags()).toEqual([]);
  });

  it('undoes a merge by restoring trashed sources and archiving the merged note', async () => {
    const first = await createNoteCommand({ title: 'First', doc: emptyDoc() });
    const second = await createNoteCommand({ title: 'Second', doc: emptyDoc() });
    if (!first.ok || !second.ok) throw new Error('fixture failed');
    const record = run({
      kind: 'selection',
      noteIds: [first.value.id, second.value.id],
    });

    const merged = await executeAgentTool(
      record,
      'merge_notes',
      {
        notes: [
          { noteId: first.value.id, baseUpdatedAt: first.value.updatedAt },
          { noteId: second.value.id, baseUpdatedAt: second.value.updatedAt },
        ],
        title: 'Combined',
        sourceFate: 'trash',
      },
      new AbortController().signal,
    );
    expect(merged.ok).toBe(true);
    if (!merged.ok || typeof merged.value !== 'object' || merged.value === null) return;
    const mergedId = (merged.value as { id: string }).id;
    expect((await library.getNote(first.value.id))?.trashedAt).toBeTruthy();
    expect((await library.getNote(second.value.id))?.trashedAt).toBeTruthy();

    record.status = 'completed';
    useAgentStore.getState().putRun(record);
    await expect(undoAgentRunCommand(record.id)).resolves.toMatchObject({ ok: true });
    expect((await library.getNote(first.value.id))?.trashedAt).toBeNull();
    expect((await library.getNote(second.value.id))?.trashedAt).toBeNull();
    expect(await library.getNote(mergedId)).toMatchObject({ archived: true });
  });

  it('returns an originally trashed note to Trash when a restore run is undone', async () => {
    const created = await createNoteCommand({ title: 'In Trash', doc: emptyDoc() });
    if (!created.ok) throw new Error(created.message);
    await trashNoteCommand(created.value.id);
    const trashed = await library.getNote(created.value.id);
    if (!trashed) throw new Error('fixture failed');
    const record = run({ kind: 'selection', noteIds: [trashed.id] });

    await expect(
      executeAgentTool(
        record,
        'restore_notes',
        { notes: [{ noteId: trashed.id, baseUpdatedAt: trashed.updatedAt }] },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ ok: true });
    expect((await library.getNote(trashed.id))?.trashedAt).toBeNull();

    record.status = 'completed';
    useAgentStore.getState().putRun(record);
    await expect(undoAgentRunCommand(record.id)).resolves.toMatchObject({ ok: true });
    expect((await library.getNote(trashed.id))?.trashedAt).toBeTruthy();
  });

  it('puts subtasks back too, and leaves a task the student changed since', async () => {
    const record = run({ kind: 'library' });
    const make = async (title: string, parentId?: string) => {
      const made = await createTaskCommand({ title, parentId });
      if (!made.ok) throw new Error(made.message);
      return made.value.id;
    };
    const parent = await make('Essay');
    const child = await make('Outline', parent);
    const other = await make('Read');
    for (const taskId of [parent, other]) {
      const task = (await library.getTask(taskId))!;
      const done = await executeAgentTool(
        record,
        'complete_task',
        { taskId, baseUpdatedAt: task.updatedAt },
        new AbortController().signal,
      );
      expect(done.ok).toBe(true);
    }
    expect((await library.getTask(child))?.status).toBe('done');
    expect((await updateTaskCommand({ taskId: other, title: 'Read it' })).ok).toBe(true);

    useAgentStore.getState().putRun({ ...record, status: 'completed' });
    expect(await undoAgentRunCommand(record.id)).toMatchObject({
      ok: true,
      value: {
        undoKept: [{ kind: 'task', id: other, name: 'Read it', why: 'changed' }],
      },
    });
    expect((await library.getTask(parent))?.status).toBe('todo');
    expect((await library.getTask(child))?.status).toBe('todo');
    expect(await library.getTask(other)).toMatchObject({
      title: 'Read it',
      status: 'done',
    });
  });

  it('preserves a run-created tag that another note started using', async () => {
    const record = run({ kind: 'library' });
    const created = await executeAgentTool(
      record,
      'create_note',
      { title: 'Agent output', tags: ['shared-later'] },
      new AbortController().signal,
    );
    expect(created.ok).toBe(true);
    const tagId = record.undoJournal.createdTagIds[0];
    if (!tagId) throw new Error('agent did not journal its tag');

    const external = await createNoteCommand({ title: 'Concurrent user note' });
    if (!external.ok) throw new Error(external.message);
    const tagged = await updateNoteCommand({
      noteId: external.value.id,
      baseUpdatedAt: external.value.updatedAt,
      tagIds: [tagId],
    });
    if (!tagged.ok) throw new Error(tagged.message);

    record.status = 'completed';
    useAgentStore.getState().putRun(record);
    await expect(undoAgentRunCommand(record.id)).resolves.toMatchObject({ ok: true });
    expect(await library.listTags()).toEqual([
      expect.objectContaining({ id: tagId, name: 'shared-later' }),
    ]);
    expect((await library.getNote(external.value.id))?.tagIds).toEqual([tagId]);
  });
});

describe('the completion audit', () => {
  const plan = (expectedTools: AgentToolName[]): AgentPlan => ({
    summary: 'Do it',
    noteReferences: [],
    steps: [{ description: 'Do it', expectedTools, noteIds: [] }],
  });
  const done = (tool: AgentToolName, args: Record<string, unknown> = {}) =>
    ({
      id: tool,
      tool,
      arguments: args,
      rationale: 'r',
      status: 'succeeded',
      startedAt: new Date(0).toISOString(),
    }) as const;

  it('owes the planned changes, not the planned reads', () => {
    expect(
      missingSuccessfulPlanTools(plan(['search_notes', 'read_attachment', 'organize']), [
        done('list_notes'),
        done('organize'),
      ]),
    ).toEqual([]);
    expect(
      missingSuccessfulPlanTools(plan(['read_note', 'update_note']), [done('read_note')]),
    ).toEqual(['update_note']);
  });

  it('counts a task created with its notes as linked', () => {
    expect(
      missingSuccessfulPlanTools(plan(['create_task', 'link_task_note']), [
        done('create_task', { title: 'PS1', noteIds: ['n1'] }),
      ]),
    ).toEqual([]);
    expect(
      missingSuccessfulPlanTools(plan(['create_task', 'link_task_note']), [
        done('create_task', { title: 'PS1' }),
      ]),
    ).toEqual(['link_task_note']);
  });
});

describe('whether a plan waits for review', () => {
  const plan = (
    expectedTools: AgentToolName[][],
    complexity?: 'simple' | 'complex',
  ): AgentPlan => ({
    summary: 'Do it',
    noteReferences: [],
    complexity,
    steps: expectedTools.map((tools) => ({
      description: 'Do it',
      expectedTools: tools,
      noteIds: [],
    })),
  });

  it('lets a small plan run, and holds a large or risky one', () => {
    expect(
      planNeedsReview(plan([['read_note'], ['manage_tags']], 'simple'), 'large'),
    ).toBe(false);
    expect(planNeedsReview(plan([['manage_tags']], 'complex'), 'large')).toBe(true);
    // The planner cannot call Trash or a merge simple.
    expect(planNeedsReview(plan([['trash_notes']], 'simple'), 'large')).toBe(true);
    expect(planNeedsReview(plan([['merge_notes']], 'simple'), 'large')).toBe(true);
    // Nor five changing steps.
    expect(
      planNeedsReview(
        plan(
          Array.from({ length: 5 }, () => ['update_note']),
          'simple',
        ),
        'large',
      ),
    ).toBe(true);
    expect(planNeedsReview(plan([['manage_tags']], 'simple'), 'always')).toBe(true);
  });

  it('stops owing a planned change the model found unnecessary', () => {
    const done = {
      id: 'r',
      tool: 'read_note' as const,
      arguments: {},
      rationale: 'r',
      status: 'succeeded' as const,
      startedAt: new Date(0).toISOString(),
    };
    expect(
      missingSuccessfulPlanTools(plan([['read_note'], ['organize']]), [done]),
    ).toEqual(['organize']);
    expect(
      missingSuccessfulPlanTools(
        plan([['read_note'], ['organize']]),
        [done],
        ['organize'],
      ),
    ).toEqual([]);
  });
});
