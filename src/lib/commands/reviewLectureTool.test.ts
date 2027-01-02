/**
 * `review_lecture` (plan §4 item 4 over MCP): propose-only. It runs the same
 * review as the Review tab, returns rows a person can find, writes nothing,
 * and refuses a note with no transcript before any model is paid for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiTransport,
  asr,
  asrRegistry,
  library,
  secrets,
  type AsrEngine,
} from '@/lib/adapters';
import { secretKeyFor } from '@/lib/ai';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { agentToolParameters, TOOL_HANDLERS } from '@/lib/mcp/toolHandlers';
import type { AgentRunRecord, AgentScope, Attachment, DocNode, Note } from '@/lib/schema';
import { useAgentStore } from '@/lib/state/agentStore';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { executeAgentTool } from './agentCommands';
import { transcribeAttachmentCommand } from './transcriptionCommands';
import {
  estimateReviewForToolCommand,
  type ReviewLectureToolResult,
} from './reviewCommands';

const p = (text: string, offsetMs: number): DocNode => ({
  type: 'paragraph',
  attrs: { audioAnchor: { recordingId: 'rec-1', offsetMs } },
  content: [{ type: 'text', text }],
});

function recording(noteId: string): Attachment {
  return {
    id: 'rec-1',
    noteId,
    assetId: 'a'.repeat(64),
    name: 'Cours.m4a',
    createdAt: '2026-11-27T08:00:00.000Z',
    annotations: [],
    url: null,
    fetchedAt: null,
    importedAnnotationKeys: [],
  };
}

/** A lecture with a recording, transcribed by the real pipeline unless told
 * not to. */
async function lecture(transcribed = true): Promise<Note> {
  const seeded = memoryLibraryAdapter.seedNote({
    title: 'Cours 4',
    lectureKey: 'meeting:2026-11-16',
    doc: {
      type: 'doc',
      content: [p('Définition du contrat', 1_000), p('Exemple', 50_000)],
    },
  });
  await memoryLibraryAdapter.upsertAttachment(recording(seeded.id));
  if (!transcribed) return seeded;
  const engine: AsrEngine = {
    id: 'mistral-api',
    capabilities: () => ({
      local: false,
      window: { seconds: 600, overlapSeconds: 3 },
      parallel: 1,
      wordTimestamps: false,
      confidences: false,
      languageHint: false,
      vocabulary: 'context-bias',
      maxVocabularyTerms: 100,
      provider: 'mistral',
    }),
    status: async () => ({ kind: 'ready' }),
    transcribeWindow: async () => ({
      language: 'fr',
      segments: [
        { start: 2, end: 6, text: 'Voici une distinction oubliée.', words: [] },
        { start: 60, end: 66, text: 'Ce sera à l’examen.', words: [] },
        { start: 125, end: 130, text: 'Lisez le chapitre deux pour lundi.', words: [] },
      ],
    }),
  };
  vi.spyOn(asrRegistry, 'resolveConfiguredEngine').mockResolvedValue(engine);
  const done = await transcribeAttachmentCommand({
    noteId: seeded.id,
    attachmentId: 'rec-1',
    engineId: 'mistral-api',
    language: 'auto',
    destination: 'append',
    useCourseVocabulary: false,
  });
  if (!done.ok) throw new Error(done.message);
  return (await library.getNote(seeded.id))!;
}

function answer(content: unknown) {
  return vi.spyOn(aiTransport, 'request').mockResolvedValue({
    status: 200,
    headers: {},
    body: JSON.stringify({
      choices: [{ message: { content: JSON.stringify(content) } }],
    }),
  });
}

function run(scope: AgentScope, tokenCeiling = 1_000_000): AgentRunRecord {
  return {
    id: `review-${Math.random()}`,
    instruction: 'What did I miss?',
    scope,
    plan: {
      summary: 'Test',
      noteReferences: [],
      steps: [{ description: 'Review', expectedTools: ['review_lecture'], noteIds: [] }],
    },
    budget: { tokenCeiling, toolCallCeiling: 10, wallClockMs: 10_000 },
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

beforeEach(async () => {
  vi.restoreAllMocks();
  await useEditorStore.getState().closeNote();
  memoryLibraryAdapter.reset();
  useRecordingStore.setState({ status: 'idle' });
  useAgentStore.setState({ runs: [], activeRunId: null });
  await useLibraryStore.getState().refreshTasks();
  vi.spyOn(asr, 'prepare').mockResolvedValue({
    jobId: 'job',
    durationMs: 600_000,
    windows: [{ index: 0, startMs: 0, endMs: 600_000 }],
  });
  vi.spyOn(asr, 'release').mockResolvedValue();
  await secrets.set(secretKeyFor('openai'), 'k');
  await useAiStore.getState().refreshProviders();
});

describe('review_lecture', () => {
  it('returns every finding with its reason and its time, and writes nothing', async () => {
    const note = await lecture();
    answer({
      missed: [{ note: 0, said: 0, text: 'La distinction entre nullité et caducité.' }],
      stressed: [{ said: 1, quote: 'Ce sera à l’examen.' }],
      tasks: [{ said: 2, title: 'Lire le chapitre 2', kind: 'reading', due: '' }],
    });
    const usage = vi.fn();
    const result = await TOOL_HANDLERS.review_lecture(
      { noteId: note.id },
      { source: 'agent', onModelUsage: usage },
    );
    if (!result.ok) throw new Error(result.message);
    const review = result.value as ReviewLectureToolResult;

    expect(review.written).toBe(false);
    expect(review.rows.map((row) => [row.kind, row.why, row.at])).toEqual([
      ['missed', 'said_not_in_notes', '0:02'],
      ['stressed', 'lecturer_stressed', '1:00'],
      ['task', 'announced_in_lecture', '2:05'],
    ]);
    const missed = review.rows[0]!;
    expect(missed.kind === 'missed' && missed.afterBlock).toEqual({
      index: 0,
      text: 'Définition du contrat',
    });
    const task = review.rows[2]!;
    expect(task.kind === 'task' && task.said).toContain('chapitre deux');

    expect(usage).toHaveBeenCalledOnce();
    expect(usage.mock.calls[0]![0]).toBeGreaterThan(0);
    const after = await library.getNote(note.id);
    expect(after!.updatedAt).toBe(note.updatedAt);
    expect(await library.listTasks({ scope: 'all' })).toHaveLength(0);
  });

  it('refuses a recording with no transcript, saying what to do, before any model', async () => {
    const note = await lecture(false);
    const send = vi.spyOn(aiTransport, 'request');
    const result = await TOOL_HANDLERS.review_lecture(
      { noteId: note.id },
      { source: 'agent' },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('not_found');
    expect(result.message).toMatch(/not been transcribed/);
    expect(result.message).toMatch(/Ask the student to transcribe it/);
    expect(send).not.toHaveBeenCalled();
  });

  it('says a note has no recording at all', async () => {
    const note = memoryLibraryAdapter.seedNote({ title: 'Lecture notes, typed only' });
    const result = await TOOL_HANDLERS.review_lecture(
      { noteId: note.id },
      { source: 'agent' },
    );
    expect(result.ok === false && result.message).toMatch(/has no lecture recording/);
  });

  it('refuses unknown kinds rather than guessing', async () => {
    const note = await lecture();
    const result = await TOOL_HANDLERS.review_lecture(
      { noteId: note.id, kinds: ['spelling'] },
      { source: 'agent' },
    );
    expect(result.ok === false && result.code).toBe('invalid_input');
  });

  it('will not review a note outside the run’s selection', async () => {
    const note = await lecture();
    const other = memoryLibraryAdapter.seedNote({ title: 'Allowed' });
    const send = vi.spyOn(aiTransport, 'request');
    const result = await executeAgentTool(
      run({ kind: 'selection', noteIds: [other.id] }),
      'review_lecture',
      { noteId: note.id },
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('is refused before the call when the transcript would not fit the run’s ceiling', async () => {
    const note = await lecture();
    const send = vi.spyOn(aiTransport, 'request');
    const result = await executeAgentTool(
      run({ kind: 'library' }, 8_200),
      'review_lecture',
      { noteId: note.id },
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('counts what was spent on a review that failed', async () => {
    const note = await lecture();
    vi.spyOn(aiTransport, 'request').mockResolvedValue({
      status: 200,
      headers: {},
      body: JSON.stringify({ choices: [{ message: { content: 'not json at all' } }] }),
    });
    const result = await executeAgentTool(
      run({ kind: 'library' }),
      'review_lecture',
      { noteId: note.id },
      new AbortController().signal,
    );
    expect(result.ok).toBe(false);
    // The call and its repair, each with the whole prompt.
    expect(result.modelTokens).toBeGreaterThan(1_000);
  });

  it('prices the prompts it would send, not only the words in them', async () => {
    const note = await lecture();
    const cost = await estimateReviewForToolCommand({ noteId: note.id });
    const sent = answer({ missed: [], stressed: [], tasks: [] });
    const usage = vi.fn();
    await TOOL_HANDLERS.review_lecture(
      { noteId: note.id },
      { source: 'agent', onModelUsage: usage },
    );
    expect(sent).toHaveBeenCalledOnce();
    const spent = usage.mock.calls.reduce((total, [tokens]) => total + tokens, 0);
    expect(spent).toBeGreaterThan(300);
    expect(cost).toBeGreaterThanOrEqual(spent);
  });

  it('does not let two reviews through on room for one', async () => {
    const note = await lecture();
    const cost = await estimateReviewForToolCommand({ noteId: note.id });
    answer({ missed: [], stressed: [], tasks: [] });
    const record = run({ kind: 'library' }, Math.round(cost * 1.5));
    const signal = new AbortController().signal;
    const results = await Promise.all(
      [1, 2].map(() =>
        executeAgentTool(record, 'review_lecture', { noteId: note.id }, signal),
      ),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    // The room is given back.
    const again = await executeAgentTool(
      record,
      'review_lecture',
      { noteId: note.id },
      signal,
    );
    expect(again.ok).toBe(true);
  });

  it('has a generated definition, like every tool', () => {
    const parameters = agentToolParameters().review_lecture as {
      required?: string[];
      properties: Record<string, unknown>;
    };
    expect(parameters.required).toEqual(['noteId']);
    expect(Object.keys(parameters.properties).sort()).toEqual([
      'attachmentId',
      'kinds',
      'noteId',
    ]);
  });
});
