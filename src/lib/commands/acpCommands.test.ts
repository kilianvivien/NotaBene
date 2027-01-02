import { beforeEach, expect, it, vi } from 'vitest';
import { acp, library, mcp, type McpBridgeRequest } from '@/lib/adapters';
import { startAgentBridge } from '@/lib/mcp/agentBridge';
import { registerSelectedText } from '@/lib/notes/selectedText';
import type { AcpChat, AcpLine, AcpScope } from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useEditorStore } from '@/lib/state/editorStore';
import {
  chooseAcpOptionCommand,
  openAcpChatCommand,
  sendAcpMessageCommand,
  sendAcpSkillCommand,
  undoAcpTurnCommand,
} from './acpCommands';
import { createCourseCommand } from './organizationCommands';
import { createNoteCommand } from './noteCommands';

const scope: AcpScope = { kind: 'library' };

const line = (id: number, text: string): AcpLine => ({
  id,
  runId: 'one',
  body: { kind: 'agent', text },
});

const chat: AcpChat = {
  id: 'chat-1',
  engine: 'vibe',
  name: 'Mistral Vibe',
  version: 3,
  state: 'working',
  error: null,
  unsaved: false,
  signIn: [],
  options: [],
  waiting: [],
  lines: [line(1, 'One'), line(2, 'Tw')],
};

beforeEach(() => {
  vi.restoreAllMocks();
  useAcpStore.setState({ chat });
});

const shown = () => useAcpStore.getState().chat!;

it('merges what changed, whatever order the whole chat arrives in', () => {
  const { merge } = useAcpStore.getState();
  merge({
    ...chat,
    version: 4,
    state: 'ready',
    lines: [line(2, 'Two'), line(3, 'Three')],
  });
  expect(shown().lines.map(({ id }) => id)).toEqual([1, 2, 3]);
  expect(shown()).toMatchObject({ state: 'ready', version: 4 });
  // The whole chat, asked for before that update and answered after it.
  merge({ ...chat, version: 2, lines: [line(1, 'O'), line(2, 'T')] });
  expect(shown().lines.map(({ body }) => 'text' in body && body.text)).toEqual([
    'One',
    'Two',
    'Three',
  ]);
  expect(shown().state).toBe('ready');
  merge({ ...chat, id: 'chat-2', version: 9, lines: [] });
  expect(shown().id).toBe('chat-1');
});

it('sends the open note and what is selected in it, as the message leaves', async () => {
  const send = vi.spyOn(acp, 'send').mockResolvedValue();
  const note = await createNoteCommand({ title: 'Entropy' });
  if (!note.ok) throw new Error(note.message);
  const forget = registerSelectedText(() => 'A passage');
  await sendAcpMessageCommand('chat-1', 'Hello', scope);
  expect(send).toHaveBeenLastCalledWith('chat-1', 'Hello', {
    noteId: null,
    selection: null,
    scope,
    shown: null,
  });
  await useEditorStore.getState().openNote(note.value.id);
  await sendAcpMessageCommand('chat-1', 'Hello', scope);
  expect(send).toHaveBeenLastCalledWith('chat-1', 'Hello', {
    noteId: note.value.id,
    selection: 'A passage',
    scope,
    shown: null,
  });
  forget();
});

/** An edit to the held note goes through the window, and has to come back with
 * the rest of its turn. */
it('undoes a turn whose edit went through the open note', async () => {
  const note = await createNoteCommand({ title: 'Entropy' });
  if (!note.ok) throw new Error(note.message);
  const { id, updatedAt } = note.value;
  await useEditorStore.getState().openNote(id);

  let ask: (request: McpBridgeRequest) => void = () => {};
  vi.spyOn(mcp, 'onRequest').mockImplementation(async (handler) => {
    ask = handler;
    return () => {};
  });
  const respond = vi.spyOn(mcp, 'respond').mockResolvedValue();
  await startAgentBridge();
  const args = { noteId: id, baseUpdatedAt: updatedAt, appendMarkdown: 'From Vibe' };
  const before = await library.observeRun('turn', 'update_note', args);
  ask({
    id: 'mcp_1',
    method: 'update_note',
    args,
    client: { name: 'Mistral Vibe', runId: 'turn' },
  });
  await vi.waitFor(() => expect(respond).toHaveBeenCalled());
  expect(respond.mock.calls[0]![1]).toMatchObject({ ok: true });
  const journal = await library.recordRun('turn', 'update_note', args, before, null, {
    touchedNotes: [],
    undoJournal: {
      notesBefore: [],
      createdNoteIds: [],
      createdCourses: [],
      createdSections: [],
      createdTagIds: [],
      tagsBeforeRename: [],
    },
  });
  expect((await library.getNote(id))?.plainText).toContain('From Vibe');

  vi.spyOn(acp, 'journal').mockResolvedValue(journal);
  const undone = vi.spyOn(acp, 'undone').mockResolvedValue();
  expect(await undoAcpTurnCommand('chat-1', 'turn')).toMatchObject({ ok: true });
  expect((await library.getNote(id))?.plainText).not.toContain('From Vibe');
  expect(useEditorStore.getState().note?.plainText).not.toContain('From Vibe');
  expect(undone).toHaveBeenCalledWith('chat-1', 'turn', {
    restored: expect.objectContaining({ notes: 1, archivedNotes: 0 }),
    kept: [],
  });

  vi.spyOn(acp, 'journal').mockRejectedValue('ACP_BUSY');
  expect(await undoAcpTurnCommand('chat-1', 'turn')).toMatchObject({
    ok: false,
    details: { acp: 'ACP_BUSY' },
  });
});

it('starts the next chat with the model and effort of the last', async () => {
  vi.spyOn(acp, 'choose').mockResolvedValue();
  await chooseAcpOptionCommand('chat-1', 'vibe', { kind: 'effort', value: 'high' });
  await chooseAcpOptionCommand('chat-1', 'vibe', { kind: 'model', value: 'large' });
  const open = vi.spyOn(acp, 'openChat').mockResolvedValue(chat);
  await openAcpChatCommand('vibe', 'en');
  // The model first: the efforts there are depend on it.
  expect(open.mock.calls[0]![0].picks).toEqual([
    { kind: 'model', value: 'large' },
    { kind: 'effort', value: 'high' },
  ]);
  // One the engine refused is not remembered.
  vi.spyOn(acp, 'choose').mockRejectedValue('ACP_OPTION');
  await chooseAcpOptionCommand('chat-1', 'vibe', { kind: 'model', value: 'gone' });
  await openAcpChatCommand('codex', 'en');
  await openAcpChatCommand('vibe', 'en');
  expect(open.mock.calls[1]![0].picks).toEqual([]);
  expect(open.mock.calls[2]![0].picks[0]).toEqual({ kind: 'model', value: 'large' });
});

it('sends a skill under its name, in its own scope', async () => {
  const send = vi.spyOn(acp, 'send').mockResolvedValue();
  const course = await createCourseCommand({ name: 'Physics' });
  if (!course.ok) throw new Error(course.message);
  const courseId = course.value.id;
  await sendAcpSkillCommand('chat-1', { skill: 'tidyCourse', courseId });
  const [, text, about] = send.mock.calls[0]!;
  expect(text).toContain('on the course "Physics" only');
  expect(about.scope).toEqual({ kind: 'course', courseId });
  expect(about.shown).toMatch(/^Tidy/);
  expect(about.shown).not.toContain(courseId);
  expect(
    await sendAcpSkillCommand('chat-1', { skill: 'tidyCourse', courseId: 'gone' }),
  ).toMatchObject({ ok: false });
  expect(send).toHaveBeenCalledTimes(1);
});
