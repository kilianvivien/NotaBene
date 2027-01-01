import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { acp } from '@/lib/adapters';
import '@/lib/i18n';
import type { AcpEngine } from '@/lib/schema/acp';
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

beforeEach(() => {
  vi.restoreAllMocks();
});

it('looks for nothing until it is asked to', async () => {
  const engines = vi.spyOn(acp, 'engines').mockResolvedValue([vibe, codex]);
  const check = vi.spyOn(acp, 'check');
  render(<OwnAgentSettings />);
  expect(engines).not.toHaveBeenCalled();

  await userEvent.click(
    screen.getByRole('button', { name: 'Look for installed agents' }),
  );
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
  await userEvent.click(
    screen.getByRole('button', { name: 'Look for installed agents' }),
  );
  const test = await screen.findByRole('button', { name: 'Test Mistral Vibe' });

  await userEvent.click(test);
  expect(await screen.findByText(/you are not signed in/)).toBeTruthy();
  await userEvent.click(test);
  expect(await screen.findByText(/starts and is signed in/)).toBeTruthy();
  await userEvent.click(test);
  expect(await screen.findByText(/did not answer within a minute/)).toBeTruthy();
  expect(check).toHaveBeenCalledTimes(3);
});
