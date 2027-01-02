import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as commands from '@/lib/commands';
import { TaskSchema, type AgentRunRecord } from '@/lib/schema';
import { useAgentStore } from '@/lib/state/agentStore';
import { useAiStore } from '@/lib/state/aiStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { AgentPanel } from './AgentPanel';

vi.mock('./useAiAvailability', () => ({
  useAiAvailability: () => ({
    available: true,
    definition: { id: 'test', label: 'Test provider' },
    baseUrl: 'https://example.test',
    model: 'test-model',
  }),
  isLocalAvailability: () => false,
}));

function plannedRun(): AgentRunRecord {
  return {
    id: 'agent-panel-run',
    instruction: 'Organize the course.',
    scope: { kind: 'course', courseId: 'course-1' },
    plan: {
      summary: 'Review and organize the current course',
      noteReferences: [],
      steps: [
        {
          description: 'Read the course notes before making changes.',
          expectedTools: ['list_notes', 'read_note'],
          noteIds: [],
        },
      ],
    },
    budget: { tokenCeiling: 200_000, toolCallCeiling: 32, wallClockMs: 600_000 },
    status: 'planned',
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
    startedAt: null,
    completedAt: null,
  };
}

beforeEach(() => {
  const run = plannedRun();
  useAgentStore.setState({ runs: [run], activeRunId: run.id });
  useAiStore.setState({ agentMode: true, askScope: 'note', running: null });
});

afterEach(() => {
  cleanup();
  useAgentStore.setState({ runs: [], activeRunId: null });
  useAiStore.setState({ agentMode: false, running: null });
  vi.restoreAllMocks();
});

const NOTHING = {
  ...{ notes: 0, tasks: 0, tags: 0, archivedNotes: 0, trashedTasks: 0 },
  ...{ deletedTags: 0, deletedSections: 0, deletedCourses: 0 },
};

describe('AgentPanel review gate', () => {
  it('shows the plan, its steps in words, and the limits before execution', () => {
    render(<AgentPanel noteId="note-1" />);

    expect(screen.getByText('Review and organize the current course')).not.toBeNull();
    expect(
      screen.getByText(/Read the course notes before making changes\./),
    ).not.toBeNull();
    // Tool names appear as the labels Settings already uses, never as
    // `list_notes`.
    expect(screen.getByText('List notes · Read note')).not.toBeNull();
    expect(screen.queryByText(/list_notes/)).toBeNull();
    // The ceilings are still on screen before the button that starts the run —
    // as a sentence, and without the word "token".
    expect(
      screen.getByText(
        'Works only on this course. Stops by itself after 32 steps or 10 min.',
      ),
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Run it' })).not.toHaveProperty(
      'disabled',
      true,
    );
  });

  it('puts focus on Run it when a plan arrives, so Return starts it', () => {
    render(<AgentPanel noteId="note-1" />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Run it' }));
  });

  it('leaves the caret where it is when the student went back to their note', () => {
    const editor = document.createElement('textarea');
    document.body.append(editor);
    editor.focus();
    render(<AgentPanel noteId="note-1" />);
    expect(document.activeElement).toBe(editor);
    editor.remove();
  });

  it('undoes a run that only touched tasks, and says what it left', async () => {
    const task = TaskSchema.parse({
      ...{ id: 't', title: 'Read', createdAt: '2026-12-01T10:00:00.000Z' },
      updatedAt: '2026-12-01T10:00:00.000Z',
    });
    const base = plannedRun();
    const run: AgentRunRecord = {
      ...base,
      status: 'completed',
      undoJournal: { ...base.undoJournal, tasksBefore: [task] },
    };
    useAgentStore.setState({ runs: [run], activeRunId: run.id });
    const undo = vi.spyOn(commands, 'undoAgentRunCommand');
    undo.mockResolvedValueOnce({
      ...{ ok: false, code: 'conflict', message: 'raw words' },
      details: { undo: { why: 'changed', notes: ['Entropy', ''] } },
    });
    render(<AgentPanel noteId="note-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Undo these changes' }));
    await screen.findByText(/Changed since: Entropy, Untitled note\./);
    expect(screen.queryByText('raw words')).toBeNull();

    undo.mockImplementationOnce(async () => {
      const undone: AgentRunRecord = {
        ...run,
        status: 'undone',
        undoRestored: { ...NOTHING, notes: 2, trashedTasks: 1 },
        undoKept: [{ kind: 'task', id: 't', name: 'Read', why: 'changed' }],
      };
      useAgentStore.getState().putRun(undone);
      return { ok: true, value: undone };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Undo these changes' }));
    await screen.findByText('“Read” was changed since.');
    screen.getByText('2 notes are as they were before.');
    screen.getByText('1 task it created is now in Trash.');
  });

  it('meters a finished run against the larger of its two ceilings', () => {
    const run: AgentRunRecord = {
      ...plannedRun(),
      status: 'completed',
      tokensUsed: 50_000,
      calls: Array.from({ length: 4 }, (_, index) => ({
        id: `call-${index}`,
        tool: 'get_app_state' as const,
        arguments: {},
        rationale: 'look',
        status: 'succeeded' as const,
        startedAt: new Date(0).toISOString(),
      })),
      summary: 'Done.',
    };
    useAgentStore.setState({ runs: [run], activeRunId: run.id });
    render(<AgentPanel noteId="note-1" />);
    // 50,000 of 200,000 tokens beats 4 of 32 actions.
    expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByText('4 actions · 25% of the allowance used')).not.toBeNull();
  });

  it('offers explicit widening when the plan requires the whole library', async () => {
    useAgentStore.setState({ runs: [], activeRunId: null });
    useAiStore.setState({ askScope: 'note', agentMode: true, running: null });
    vi.spyOn(commands, 'planAgentCommand').mockResolvedValue({
      ok: false,
      code: 'scope_denied',
      message: 'This task requires “All notes”.',
      details: { kind: 'scope_required', requiredScope: 'library' },
    });

    render(<AgentPanel noteId="note-1" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Agent' }), {
      target: { value: 'Create an Environment course' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const widen = await screen.findByRole('button', { name: 'Use All notes' });
    expect(screen.getByRole('alert').textContent).toContain(
      'This task requires “All notes”.',
    );
    fireEvent.click(widen);
    expect(useAiStore.getState().askScope).toBe('library');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows trusted titles and never internal note ids in a plan', () => {
    const active = plannedRun();
    active.plan = {
      summary: 'Read note-1',
      noteReferences: [{ noteId: 'note-1', title: 'Limits' }],
      steps: [
        {
          description: 'Read note-1 before filing it.',
          expectedTools: ['read_note'],
          noteIds: ['note-1'],
        },
      ],
    };
    useAgentStore.setState({ runs: [active], activeRunId: active.id });

    render(<AgentPanel noteId="note-1" />);

    expect(screen.getAllByText(/Limits/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/note-1/)).toBeNull();
  });

  it('describes finished calls without exposing internal fields or raw details', () => {
    const active = plannedRun();
    active.status = 'completed';
    active.summary = 'The course is organized.';
    active.tokensUsed = 4_200;
    active.plan.steps[0]!.description =
      'Read the note and get its updatedAt before changing it.';
    active.calls = [
      {
        id: 'call-1',
        tool: 'search_notes',
        arguments: { query: 'canicule' },
        rationale: 'Find the notes worth merging.',
        status: 'succeeded',
        // Truncated exactly as the run journal stores it: unparseable, which is
        // why the arguments are what the line is built from.
        resultPreview: '[{"id":"71dnBlhpiffq","courseId":null,"title":"Canic…',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
      {
        id: 'call-2',
        tool: 'update_note',
        arguments: { noteId: 'note-1' },
        rationale: 'Read its updatedAt before changing it.',
        status: 'succeeded',
        resultPreview: '{"title":"Limits"}',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      },
    ];
    active.touchedNotes = [
      { noteId: 'note-1', title: 'Limits', snapshotId: 'snapshot-1', created: false },
    ];
    useAgentStore.setState({ runs: [active], activeRunId: active.id });

    render(<AgentPanel noteId="note-1" />);

    expect(screen.getByText('Searched for “canicule”')).not.toBeNull();
    expect(screen.getByText('Rewrote “Limits”')).not.toBeNull();
    expect(screen.queryByText(/updatedAt/)).toBeNull();
    expect(screen.queryByText(/71dnBlhpiffq/)).toBeNull();
    expect(screen.queryByText('Technical details')).toBeNull();
    expect(screen.getByText('The course is organized.')).not.toBeNull();
    expect(screen.getByTitle('Open the version from before this run')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Undo these changes' })).not.toHaveProperty(
      'disabled',
      true,
    );
  });

  it('plans a follow-up with the finished run as context', async () => {
    const active = plannedRun();
    active.status = 'completed';
    active.summary = 'The course is organized.';
    active.completedAt = new Date().toISOString();
    useAgentStore.setState({ runs: [active], activeRunId: active.id });
    const plan = vi.spyOn(commands, 'planAgentCommand').mockResolvedValue({
      ok: true,
      value: { ...plannedRun(), id: 'follow-up', parentRunId: active.id },
    });

    render(<AgentPanel noteId="note-1" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up' }), {
      target: { value: 'Make the recap shorter.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(plan).toHaveBeenCalledOnce());
    expect(plan).toHaveBeenCalledWith(
      expect.objectContaining({
        instruction: 'Make the recap shorter.',
        followUpTo: active.id,
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('runs a task that needs no review straight away', async () => {
    useAgentStore.setState({ runs: [], activeRunId: null });
    const small = { ...plannedRun(), id: 'small', reviewed: false };
    vi.spyOn(commands, 'planAgentCommand').mockImplementation(async () => {
      useAgentStore.setState({ runs: [small], activeRunId: small.id });
      return { ok: true, value: small };
    });
    const run = vi
      .spyOn(commands, 'runAgentCommand')
      .mockResolvedValue({ ok: true, value: { ...small, status: 'completed' } });

    render(<AgentPanel noteId="note-1" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Agent' }), {
      target: { value: 'Tag this note as revision.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(run).toHaveBeenCalledWith('small', expect.anything()));
  });

  it('holds a larger task at the plan, and says why', () => {
    useAgentStore.setState({
      runs: [{ ...plannedRun(), reviewed: true }],
      activeRunId: 'agent-panel-run',
    });
    const run = vi.spyOn(commands, 'runAgentCommand');
    render(<AgentPanel noteId="note-1" />);
    expect(
      screen.getByText('A larger task, so here is the plan before anything changes.'),
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Run it' })).not.toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('offers to keep going after a run stopped at its limit, and says the error once', async () => {
    const stopped: AgentRunRecord = {
      ...plannedRun(),
      status: 'failed',
      stoppedAt: 'tools',
      error: 'The run reached its step limit.',
      completedAt: new Date().toISOString(),
    };
    useAgentStore.setState({ runs: [stopped], activeRunId: stopped.id });
    const plan = vi.spyOn(commands, 'planAgentCommand').mockResolvedValue({
      ok: false,
      code: 'cancelled',
      message: 'cancelled',
    });
    render(<AgentPanel noteId="note-1" />);
    expect(screen.getAllByText('The run reached its step limit.')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep going' }));
    await waitFor(() =>
      expect(plan).toHaveBeenCalledWith(
        expect.objectContaining({
          followUpTo: stopped.id,
          instruction: 'Keep going: finish the task from where you stopped.',
        }),
        expect.anything(),
      ),
    );
  });

  it('does not claim note scope when there is no note to scope to', () => {
    // The scope control is shared with Ask, which cannot open without a note.
    // The agent can: ⌘⌥A works from an empty editor, and the executor would
    // widen "this note" to the whole library without saying so.
    useAgentStore.setState({ runs: [], activeRunId: null });
    useAiStore.setState({ askScope: 'note' });

    render(<AgentPanel noteId={null} />);

    expect(screen.getByTitle('Scope · All notes')).not.toBeNull();
    expect(screen.queryByTitle('Scope · This note')).toBeNull();
  });

  it('leaves a running agent running when the panel goes away', () => {
    const active = plannedRun();
    active.status = 'running';
    useAgentStore.setState({ runs: [active], activeRunId: active.id });
    useAiStore.setState({ running: 'agent' });

    const view = render(<AgentPanel noteId="note-1" />);
    expect(screen.getByRole('button', { name: /Stop/ })).not.toBeNull();

    // Closing the inspector, opening another note, or switching the Agent
    // switch off must not cancel the run — only the Stop button does.
    view.unmount();
    expect(useAiStore.getState().running).toBe('agent');
  });

  it('says it is finishing, not done, while the model decides after the last step', () => {
    const active = plannedRun();
    active.status = 'running';
    active.calls = ['list_notes', 'read_note'].map((tool, index) => ({
      id: `call-${index}`,
      tool: tool as 'list_notes' | 'read_note',
      arguments: {},
      rationale: 'Read the course notes before making changes.',
      status: 'succeeded' as const,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    }));
    active.touchedNotes = [
      { noteId: 'note-1', title: 'Limits', snapshotId: 'snapshot-1', created: false },
    ];
    useAgentStore.setState({ runs: [active], activeRunId: active.id });
    useAiStore.setState({ running: 'agent' });

    render(<AgentPanel noteId="note-1" />);

    expect(screen.getByRole('status').textContent).toBe(
      'Checking the result before finishing…',
    );
    // The result waits for the run to end, so a live run never looks finished.
    expect(screen.queryByText('Result')).toBeNull();
    // Once approved, the ceilings sentence has done its job.
    expect(screen.queryByText(/Stops by itself/)).toBeNull();
  });
});

describe('AgentPanel changeset review', () => {
  function pendingRun(): AgentRunRecord {
    const refs = Array.from({ length: 12 }, (_, index) => ({
      noteId: `note-${index}`,
      baseUpdatedAt: '2026-09-28T10:00:00.000Z',
    }));
    return {
      ...plannedRun(),
      status: 'completed',
      summary: 'Archived last term’s notes.',
      calls: [
        {
          id: 'call-1',
          tool: 'archive_notes',
          arguments: { notes: refs },
          rationale: 'Archive last term',
          status: 'succeeded',
          resultPreview: '{"staged":true,"notes":12,"note":"Recorded…"}',
          startedAt: '2026-09-28T10:00:00.000Z',
          completedAt: '2026-09-28T10:00:01.000Z',
        },
      ],
      changeset: {
        state: 'pending',
        calls: [{ id: 'staged-1', tool: 'archive_notes', arguments: { notes: refs } }],
        noteVersions: {},
      },
    };
  }

  it('shows what will change and asks for Apply before anything lands', () => {
    const run = pendingRun();
    useAgentStore.setState({ runs: [run], activeRunId: run.id });
    render(<AgentPanel noteId="note-1" />);

    expect(screen.getByText('12 notes archived')).not.toBeNull();
    expect(screen.getByText(/Nothing here has been changed yet/)).not.toBeNull();
    // The step says it was set aside, not that it archived anything.
    expect(screen.getByText('12 notes set aside for your review')).not.toBeNull();
    expect(screen.queryByText(/Archived 12 notes/)).toBeNull();
    // The decision replaces the follow-up composer until it is made.
    expect(screen.queryByLabelText('Follow-up')).toBeNull();

    const apply = vi
      .spyOn(commands, 'applyAgentChangesetCommand')
      .mockResolvedValue({ ok: true, value: run });
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(apply).toHaveBeenCalledWith(run.id);
  });

  it('says plainly when the student cancelled', () => {
    const run = pendingRun();
    run.changeset!.state = 'discarded';
    useAgentStore.setState({ runs: [run], activeRunId: run.id });
    render(<AgentPanel noteId="note-1" />);
    expect(screen.getByText(/Changes cancelled\. Nothing was changed\./)).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).toBeNull();
  });
});

describe('AgentPanel skills', () => {
  beforeEach(() => {
    useAgentStore.setState({ runs: [], activeRunId: null });
    useLibraryStore.setState({
      courses: [
        {
          id: 'course-1',
          name: 'Microeconomics',
        } as ReturnType<typeof useLibraryStore.getState>['courses'][number],
      ],
    });
  });

  it('offers the skills as cards, and After the lecture only with a note open', () => {
    render(<AgentPanel noteId={null} />);
    expect(screen.getByRole('button', { name: /Prepare an exam/ })).not.toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByRole('button', { name: /After the lecture/ })).toHaveProperty(
      'disabled',
      true,
    );
    expect(screen.getByText('Open the lecture note first.')).not.toBeNull();
  });

  it('shows what a skill will do, and starts it with what it asked for', async () => {
    const start = vi.spyOn(commands, 'planAgentSkillCommand').mockResolvedValue({
      ok: false,
      code: 'cancelled',
      message: 'cancelled',
    });
    render(<AgentPanel noteId={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Tidy a course/ }));

    const setup = screen.getByRole('region', { name: 'Tidy a course' });
    expect(setup.textContent).toContain('Merge notes that duplicate each other');
    // It may merge, so the plan waits for the student.
    expect(setup.textContent).toContain('You see the plan before anything changes.');
    fireEvent.click(screen.getByRole('button', { name: 'Start: Tidy a course' }));
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith({
        skill: 'tidyCourse',
        noteId: undefined,
        courseId: 'course-1',
        examDate: undefined,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: /Prepare an exam/ })).not.toBeNull();
  });

  it('will not start an exam plan without a date', () => {
    render(<AgentPanel noteId={null} />);
    fireEvent.click(screen.getByRole('button', { name: /Prepare an exam/ }));
    expect(screen.getByRole('button', { name: 'Start: Prepare an exam' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});
