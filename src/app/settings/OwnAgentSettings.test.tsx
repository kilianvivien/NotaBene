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
  chats: true,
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
  chats: false,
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

it('changes agent on an engine’s own button, and offers only tried ones', async () => {
  vi.spyOn(acp, 'engines').mockResolvedValue([
    vibe,
    { ...codex, presence: 'installed', program: '/opt/codex-acp' },
  ]);
  render(<OwnAgentSettings />);
  await userEvent.click(screen.getByRole('radio', { name: /Your own agent/ }));
  expect(engine()).toBe('notabene');
  expect(await screen.findByText(/Until then the NotaBene agent keeps/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Use Codex' })).toBeNull();
  expect(screen.getByText(/not talk to it from NotaBene yet/)).toBeTruthy();

  await userEvent.click(screen.getByRole('button', { name: 'Use Mistral Vibe' }));
  expect(engine()).toBe('vibe');
  expect(screen.getByText('In use')).toBeTruthy();
});

it('asks before going back ends a conversation', async () => {
  vi.spyOn(acp, 'engines').mockResolvedValue([vibe]);
  const close = vi.spyOn(acp, 'closeChat').mockResolvedValue();
  await useSettingsStore.getState().update({ agentEngine: 'vibe' });
  useAcpStore.setState({
    chat: {
      id: 'chat-1',
      engine: 'vibe',
      name: 'Mistral Vibe',
      version: 1,
      state: 'ready',
      error: null,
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
  await userEvent.click(screen.getByRole('button', { name: 'End it and change' }));
  expect(close).toHaveBeenCalledWith('chat-1');
  expect(engine()).toBe('notabene');
  expect(useAcpStore.getState().chat).toBeNull();
});
