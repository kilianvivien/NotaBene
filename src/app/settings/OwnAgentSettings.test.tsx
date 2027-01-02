import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { acp } from '@/lib/adapters';
import '@/lib/i18n';
import type { AcpEngine } from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { OwnAgentSettings } from './OwnAgentSettings';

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
const codex: AcpEngine = {
  ...vibe,
  id: 'codex',
  name: 'Codex',
  maker: 'OpenAI',
  presence: 'adapterMissing',
  program: null,
  install: 'npm install -g codex-acp',
  readsWithoutAsking: true,
};

beforeEach(async () => {
  vi.restoreAllMocks();
  useAcpStore.setState({ chat: null });
  await useSettingsStore.getState().update({ agentEngine: 'notabene' });
});

it('looks for nothing until it is asked to', async () => {
  const engines = vi.spyOn(acp, 'engines').mockResolvedValue([vibe, codex]);
  const check = vi.spyOn(acp, 'check');
  render(<OwnAgentSettings />);
  expect(engines).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('radio', { name: /Your own agent/ }));
  expect(await screen.findByText('Installed, not tested yet.')).toBeTruthy();
  // What is missing is named, with the command that adds it.
  expect(screen.getByText(/Codex is installed, but not the part/)).toBeTruthy();
  expect(screen.getByText('npm install -g codex-acp')).toBeTruthy();
  expect(check).not.toHaveBeenCalled();
});

it('tells signed out, ready and failed apart', async () => {
  vi.spyOn(acp, 'engines').mockResolvedValue([vibe]);
  const check = vi
    .spyOn(acp, 'check')
    .mockResolvedValueOnce({
      signedIn: false,
      version: '3.2',
      images: true,
      resume: true,
    })
    .mockResolvedValueOnce({ signedIn: true, version: '3.2', images: true, resume: true })
    .mockRejectedValueOnce('ACP_TIMEOUT');
  render(<OwnAgentSettings />);
  await userEvent.click(screen.getByRole('radio', { name: /Your own agent/ }));
  const test = await screen.findByRole('button', { name: 'Test Mistral Vibe' });

  await userEvent.click(test);
  expect(await screen.findByText(/you are not signed in/)).toBeTruthy();
  await userEvent.click(test);
  expect(await screen.findByText(/starts and is signed in/)).toBeTruthy();
  await userEvent.click(test);
  expect(await screen.findByText(/did not answer within a minute/)).toBeTruthy();
  expect(check).toHaveBeenCalledTimes(3);
});

const engine = () => useSettingsStore.getState().settings.agentEngine;

it('changes agent on an engine’s own button', async () => {
  vi.spyOn(acp, 'engines').mockResolvedValue([
    vibe,
    { ...codex, presence: 'installed', program: '/opt/codex-acp' },
  ]);
  render(<OwnAgentSettings />);
  await userEvent.click(screen.getByRole('radio', { name: /Your own agent/ }));
  expect(engine()).toBe('notabene');
  expect(await screen.findByText(/Until then the NotaBene agent keeps/)).toBeTruthy();
  expect(screen.getByText(/can read any file on this Mac without asking/)).toBeTruthy();

  await userEvent.click(screen.getByRole('button', { name: 'Use Mistral Vibe' }));
  expect(engine()).toBe('vibe');
  await userEvent.click(screen.getByRole('button', { name: 'Use Codex' }));
  expect(engine()).toBe('codex');
  expect(screen.getByRole('button', { name: 'Use Mistral Vibe' })).toBeTruthy();
  expect(screen.getByText('In use')).toBeTruthy();
});

it('asks before going back stops an agent at work', async () => {
  vi.spyOn(acp, 'engines').mockResolvedValue([vibe]);
  const close = vi.spyOn(acp, 'closeChat').mockResolvedValue();
  await useSettingsStore.getState().update({ agentEngine: 'vibe' });
  useAcpStore.setState({
    chat: {
      id: 'chat-1',
      engine: 'vibe',
      name: 'Mistral Vibe',
      version: 1,
      state: 'working',
      error: null,
      unsaved: false,
      signIn: [],
      options: [],
      waiting: [],
      lines: [{ id: 1, runId: 'a', body: { kind: 'student', text: 'Hello' } }],
    },
  });
  render(<OwnAgentSettings />);
  await userEvent.click(screen.getByRole('radio', { name: /NotaBene agent/ }));
  expect(engine()).toBe('vibe');
  expect(close).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Stop it and change' }));
  expect(close).toHaveBeenCalledWith('chat-1');
  expect(engine()).toBe('notabene');
  expect(useAcpStore.getState().chat).toBeNull();
});

it('clears kept conversations, once it is sure, and says nothing when there are none', async () => {
  const storage = vi
    .spyOn(acp, 'chatStorage')
    .mockResolvedValueOnce({ count: 0, bytes: 0 })
    .mockResolvedValueOnce({ count: 3, bytes: 2_000_000 })
    .mockResolvedValue({ count: 0, bytes: 0 });
  const clear = vi.spyOn(acp, 'clearChats').mockResolvedValue();
  const first = render(<OwnAgentSettings />);
  await vi.waitFor(() => expect(storage).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('button', { name: 'Delete all…' })).toBeNull();
  first.unmount();

  render(<OwnAgentSettings />);
  expect(await screen.findByText(/3 saved conversations/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Delete all…' }));
  expect(clear).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Delete all' }));
  expect(clear).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(screen.queryByText(/saved conversation/)).toBeNull());
});
