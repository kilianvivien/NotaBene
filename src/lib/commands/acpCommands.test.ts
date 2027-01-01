import { beforeEach, expect, it, vi } from 'vitest';
import { acp, library, mcp, type McpBridgeRequest } from '@/lib/adapters';
import { startAgentBridge } from '@/lib/mcp/agentBridge';
import { registerSelectedText } from '@/lib/notes/selectedText';
import type { AcpChat, AcpLine } from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { sendAcpMessageCommand, undoAcpTurnCommand } from './acpCommands';
import { createNoteCommand } from './noteCommands';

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
  signIn: [],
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
  await sendAcpMessageCommand('chat-1', 'Hello');
  expect(send).toHaveBeenLastCalledWith('chat-1', 'Hello', {
    noteId: null,
    selection: null,
  });
  await useEditorStore.getState().openNote(note.value.id);
  await sendAcpMessageCommand('chat-1', 'Hello');
  expect(send).toHaveBeenLastCalledWith('chat-1', 'Hello', {
    noteId: note.value.id,
    selection: 'A passage',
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
  expect(undone).toHaveBeenCalledWith('chat-1', 'turn', []);

  vi.spyOn(acp, 'journal').mockRejectedValue('ACP_BUSY');
  expect(await undoAcpTurnCommand('chat-1', 'turn')).toMatchObject({
    ok: false,
    details: { acp: 'ACP_BUSY' },
  });
});
