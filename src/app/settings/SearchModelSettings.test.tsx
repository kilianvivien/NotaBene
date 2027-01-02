import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SearchModelStatus } from '@/lib/adapters';
import '@/lib/i18n';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { SearchModelSettings } from './SearchModelSettings';

const fake = vi.hoisted(() => ({
  choose: vi.fn(async () => undefined),
  status: vi.fn(),
  getApple: vi.fn(async () => undefined),
  download: vi.fn(async () => undefined),
  cancelDownload: vi.fn(async () => undefined),
  remove: vi.fn(async () => undefined),
}));
vi.mock('@/lib/adapters', async (original) => ({
  ...(await original<typeof import('@/lib/adapters')>()),
  searchModels: fake,
}));

const idle: SearchModelStatus = {
  active: 'apple',
  read: 12,
  total: 12,
  unusable: 0,
  older: false,
  problem: null,
  installed: false,
  downloading: false,
  downloaded: 0,
  downloadSize: 135_429_554,
  downloadFailure: null,
};
const card = (name: RegExp) => screen.getByRole('radio', { name });
const chosen = () => useSettingsStore.getState().settings.searchModel;

beforeEach(async () => {
  vi.clearAllMocks();
  fake.status.mockResolvedValue(idle);
  await useSettingsStore.getState().update({ searchModel: 'apple' });
});

it('starts with Apple’s model and says what has been read', async () => {
  render(<SearchModelSettings />);
  expect(card(/Apple/).getAttribute('aria-checked')).toBe('true');
  expect(await screen.findByText('Ready. 12 notes read.')).toBeTruthy();
});

it('sends nothing to Mistral until the button under the warning', async () => {
  const user = userEvent.setup();
  render(<SearchModelSettings />);
  await user.click(card(/Mistral/));
  expect(screen.getByText(/Mistral receives the text of every note/)).toBeTruthy();
  expect(fake.choose).not.toHaveBeenCalled();
  expect(chosen()).toBe('apple');

  await user.click(screen.getByRole('button', { name: 'Send my notes and use it' }));
  await waitFor(() => expect(fake.choose).toHaveBeenCalledWith('mistral'));
  expect(chosen()).toBe('mistral');
});

it('downloads on a click only, then uses the model', async () => {
  const user = userEvent.setup();
  render(<SearchModelSettings />);
  await screen.findByText(/Ready/);
  await user.click(card(/e5/));
  expect(fake.download).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Download and use' }));
  await waitFor(() => expect(fake.choose).toHaveBeenCalledWith('e5'));
  expect(fake.download).toHaveBeenCalledOnce();
  expect(chosen()).toBe('e5');
});

it('keeps the old model when the download fails, and says why', async () => {
  const user = userEvent.setup();
  fake.download.mockImplementationOnce(async () => {
    fake.status.mockResolvedValue({ ...idle, downloadFailure: 'no_space' });
    throw new Error('no_space');
  });
  render(<SearchModelSettings />);
  await screen.findByText(/Ready/);
  await user.click(card(/e5/));
  await user.click(screen.getByRole('button', { name: 'Download and use' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'not enough free space',
  );
  expect(chosen()).toBe('apple');
});

it('says what still works when the chosen model cannot', async () => {
  const user = userEvent.setup();
  await useSettingsStore.getState().update({ searchModel: 'mistral' });
  fake.status.mockResolvedValue({
    ...idle,
    active: 'mistral',
    read: 0,
    problem: 'no_key',
  });
  render(<SearchModelSettings />);
  const status = await screen.findByRole('status');
  expect(status.textContent).toContain('There is no Mistral key');
  expect(status.textContent).toContain('search finds words only');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(fake.choose).toHaveBeenCalledWith('mistral'));
});

it('offers Apple’s newer model only where macOS lacks it', async () => {
  const user = userEvent.setup();
  const first = render(<SearchModelSettings />);
  await screen.findByText(/Ready/);
  expect(screen.queryByRole('button', { name: 'Get the newer model' })).toBeNull();
  first.unmount();

  fake.status.mockResolvedValue({ ...idle, older: true, unusable: 2 });
  fake.getApple.mockRejectedValueOnce(new Error('unavailable'));
  render(<SearchModelSettings />);
  expect(
    await screen.findByText(/2 of them can only be found by their words/),
  ).toBeTruthy();
  expect(fake.getApple).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Get the newer model' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
});
