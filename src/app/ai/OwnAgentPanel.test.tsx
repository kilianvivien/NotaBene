import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { acp } from '@/lib/adapters';
import '@/lib/i18n';
import type { AcpChat, AcpEngine, AcpLine } from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useAiStore } from '@/lib/state/aiStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import OwnAgentPanel from './OwnAgentPanel';

const vibe: AcpEngine = {
  id: 'vibe',
  name: 'Mistral Vibe',
  maker: 'Mistral AI',
  presence: 'installed',
  program: '/opt/vibe-acp',
  install: 'uv tool install mistral-vibe',
  docs: 'https://docs.mistral.ai/',
  readsWithoutAsking: false,
  tried: true,
};
const fresh: AcpChat = {
  id: 'chat-1',
  engine: 'vibe',
  name: 'Mistral Vibe',
  version: 1,
  state: 'ready',
  error: null,
  unsaved: false,
  signIn: [],
  options: [
    {
      kind: 'model',
      current: 'medium',
      choices: [
        { value: 'medium', name: 'Medium 3.5', description: null },
        { value: 'large', name: 'Large 4', description: null },
      ],
    },
  ],
  waiting: [],
  lines: [],
};
const line = (id: number, runId: string, body: AcpLine['body']): AcpLine => ({
  id,
  runId,
  body,
});
const change = (
  id: string,
  answer: 'open' | 'done' | 'late',
  args: object = { noteId: 'n-1', title: 'Heat' },
  always = false,
): AcpLine['body'] => ({
  kind: 'change',
  answer,
  error: null,
  card: {
    id,
    tool: 'update_note',
    always,
    change: {
      notes: [{ id: 'n-1', title: 'Entropy' }],
      task: null,
      courses: [],
      hunks: [],
      arguments: args,
    },
  },
});
const show = (chat: Partial<AcpChat>) =>
  act(() => useAcpStore.setState({ chat: { ...fresh, ...chat } }));

beforeEach(() => {
  vi.restoreAllMocks();
  useAcpStore.setState({ chat: null });
  useSettingsStore.setState((state) => ({
    settings: { ...state.settings, ownAgentsStarted: [], mcpScope: 'write' },
  }));
  useAiStore.setState({ askScope: 'library' });
  vi.spyOn(acp, 'engines').mockResolvedValue([vibe]);
  vi.spyOn(acp, 'onChat').mockResolvedValue(() => {});
  vi.spyOn(acp, 'chat').mockResolvedValue(null);
});

it('says what it is before it starts, and starts with the first message', async () => {
  const open = vi.spyOn(acp, 'openChat').mockResolvedValue(fresh);
  const send = vi.spyOn(acp, 'send').mockResolvedValue();
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  expect(await screen.findByText(/sends what it reads to Mistral AI/)).toBeTruthy();
  expect(open).not.toHaveBeenCalled();

  await userEvent.type(screen.getByRole('textbox'), 'Hello{Enter}');
  expect(open).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]!.slice(0, 2)).toEqual(['chat-1', 'Hello']);
  expect(send.mock.calls[0]![2].scope).toEqual({ kind: 'library' });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
});

it('warns before the first start of an engine only', async () => {
  const warning = 'Before you start with Mistral Vibe';
  const open = vi.spyOn(acp, 'openChat').mockRejectedValueOnce(new Error('no'));
  const first = render(<OwnAgentPanel engine="vibe" noteId={null} />);
  const start = () => screen.findByRole('button', { name: 'Start Mistral Vibe' });
  // A start that failed is not a first use.
  await userEvent.click(await start());
  expect(screen.getByText(warning)).toBeTruthy();
  open.mockResolvedValue(fresh);
  await userEvent.click(await start());
  expect(useSettingsStore.getState().settings.ownAgentsStarted).toEqual(['vibe']);
  first.unmount();

  act(() => useAcpStore.setState({ chat: null }));
  const again = render(<OwnAgentPanel engine="vibe" noteId={null} />);
  await start();
  expect(screen.queryByText(warning)).toBeNull();
  again.unmount();

  // Another engine still says what it is.
  vi.spyOn(acp, 'engines').mockResolvedValue([{ ...vibe, id: 'codex', name: 'Codex' }]);
  render(<OwnAgentPanel engine="codex" noteId={null} />);
  expect(await screen.findByText('Before you start with Codex')).toBeTruthy();
});

it('does not send on the Return that ends an accent', async () => {
  const send = vi.spyOn(acp, 'send').mockResolvedValue();
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  show({});
  const box = screen.getByRole('textbox');
  fireEvent.change(box, { target: { value: 'é' } });
  fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
  expect(send).not.toHaveBeenCalled();
});

it('asks for each change in words, and answers the one card', async () => {
  const answer = vi.spyOn(acp, 'answer').mockResolvedValue(true);
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  show({
    state: 'working',
    lines: [
      line(1, 'a', { kind: 'student', text: 'Rename it' }),
      line(2, 'a', change('one', 'open')),
      line(3, 'a', change('two', 'open', { noteId: 'n-1', colour: 'red' }, true)),
    ],
  });
  expect(screen.getByText('New title: Heat')).toBeTruthy();
  expect(screen.getByText('Mistral Vibe is waiting for your answer.')).toBeTruthy();
  const cards = document.querySelectorAll<HTMLElement>('[data-agent-card]');
  // Said whole, and not: the second shows the call itself.
  expect([...cards].map((card) => card.querySelector('details')!.open)).toEqual([
    false,
    true,
  ]);
  const second = within(cards[1]!);
  expect(second.queryByRole('button', { name: 'Allow for this chat' })).toBeNull();
  await userEvent.click(second.getByRole('button', { name: 'Allow once' }));
  expect(answer).toHaveBeenCalledWith('chat-1', 'two', 'once');
});

it('undoes one turn, and not while the agent works', async () => {
  const journal = vi.spyOn(acp, 'journal').mockRejectedValue('ACP_BUSY');
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  const lines = [
    line(1, 'a', { kind: 'student', text: 'One' }),
    line(2, 'a', change('one', 'done')),
    line(3, 'b', { kind: 'student', text: 'Two' }),
  ];
  show({ state: 'working', lines });
  const undo = () => screen.getByRole('button', { name: 'Undo these changes' });
  expect(undo()).toHaveProperty('disabled', true);
  show({ lines });
  await userEvent.click(undo());
  expect(journal).toHaveBeenCalledWith('chat-1', 'a');
  expect(await screen.findByText(/one of its changes is waiting/)).toBeTruthy();
  show({
    lines: [
      ...lines,
      line(4, 'a', {
        kind: 'undone',
        undone: 'a',
        restored: null,
        kept: [],
      }),
    ],
  });
  expect(screen.queryByRole('button', { name: 'Undo these changes' })).toBeNull();
});

it('gives back what was not sent when it is stopped', async () => {
  vi.spyOn(acp, 'stop').mockResolvedValue(['And the title']);
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  show({
    state: 'working',
    waiting: ['And the title'],
    lines: [line(1, 'a', { kind: 'student', text: 'One' })],
  });
  await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    'And the title',
  );
});

it('has one way on when nothing can be sent', async () => {
  const signIn = vi.spyOn(acp, 'signIn').mockResolvedValue();
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  show({ state: 'signedOut', signIn: [{ id: 'browser', name: 'Sign in with Mistral' }] });
  expect(screen.queryByRole('textbox')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Sign in with Mistral' }));
  expect(signIn).toHaveBeenCalledWith('chat-1', 'browser');
  show({ state: 'signedOut' });
  expect(screen.getByText(/Open it in Terminal to sign in/)).toBeTruthy();

  const close = vi.spyOn(acp, 'closeChat').mockResolvedValue();
  const open = vi.spyOn(acp, 'openChat').mockResolvedValue(fresh);
  show({
    state: 'ended',
    error: 'ACP_CRASHED',
    lines: [line(1, 'a', { kind: 'student', text: 'One' })],
  });
  expect(screen.getByText(/stopped by itself/)).toBeTruthy();
  // It is kept, so it can be gone on with, and leaving it asks nothing.
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(open.mock.calls[0]![0].chat).toBe('chat-1');
  await userEvent.click(screen.getByRole('button', { name: 'New conversation' }));
  expect(close).toHaveBeenCalledWith('chat-1');
});

const kept = (id: string, title: string, engine = 'vibe') => ({
  id,
  engine,
  title,
  updatedAt: '2026-12-31T10:00:00.000Z',
});
const list = () => userEvent.click(screen.getByRole('button', { name: 'Conversations' }));

it('reads a kept conversation without starting anything, and goes on with it', async () => {
  vi.spyOn(acp, 'chats').mockResolvedValue([
    kept('old', 'Yesterday’s plan'),
    kept('other', 'With Codex', 'codex'),
  ]);
  vi.spyOn(acp, 'readChat').mockResolvedValue({
    ...fresh,
    id: 'old',
    version: 0,
    state: 'saved',
    options: [],
    lines: [
      line(1, 'a', { kind: 'student', text: 'Make a plan' }),
      line(2, 'a', change('one', 'done')),
    ],
  });
  const open = vi.spyOn(acp, 'openChat').mockResolvedValue({ ...fresh, id: 'old' });
  const send = vi.spyOn(acp, 'send').mockResolvedValue();
  const journal = vi.spyOn(acp, 'journal').mockRejectedValue('ACP_BUSY');
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  await list();
  expect(screen.queryByText('With Codex')).toBeNull();
  await userEvent.click(await screen.findByRole('button', { name: /^Yesterday’s plan/ }));
  expect(await screen.findByText('Make a plan')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Undo these changes' }));
  expect(journal).toHaveBeenCalledWith('old', 'a');
  expect(open).not.toHaveBeenCalled();

  await userEvent.type(screen.getByRole('textbox'), 'Go on{Enter}');
  expect(open.mock.calls[0]![0].chat).toBe('old');
  expect(send.mock.calls[0]!.slice(0, 2)).toEqual(['old', 'Go on']);
});

it('asks before it leaves an agent at work, and before it deletes', async () => {
  vi.spyOn(acp, 'chats').mockResolvedValue([kept('old', 'Older'), kept('chat-1', 'Now')]);
  const read = vi
    .spyOn(acp, 'readChat')
    .mockResolvedValue({ ...fresh, id: 'old', state: 'saved' });
  const remove = vi.spyOn(acp, 'deleteChat').mockResolvedValue();
  const close = vi.spyOn(acp, 'closeChat').mockResolvedValue();
  render(<OwnAgentPanel engine="vibe" noteId={null} />);
  show({
    state: 'working',
    lines: [line(1, 'a', { kind: 'student', text: 'One' })],
  });
  await list();
  await userEvent.click(await screen.findByRole('button', { name: /^Older/ }));
  expect(read).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Stop it and leave' }));
  expect(read).toHaveBeenCalledWith('old');
  expect(close).toHaveBeenCalledWith('chat-1');

  await list();
  await userEvent.click(await screen.findByRole('button', { name: 'Delete “Older”' }));
  expect(remove).not.toHaveBeenCalled();
  expect(screen.getByText(/may keep its own copy outside/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(remove).toHaveBeenCalledWith('old');
  expect(useAcpStore.getState().chat).toBeNull();
});
