import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { externalLinks } from '@/lib/adapters';
import { providerById } from '@/lib/ai/providers';
import { migrateSettings, useSettingsStore } from '@/lib/state/settingsStore';
import { WebSources } from './WebSearch';
import { useWebSearch } from './useWebSearch';

function Composer({
  send,
  provider = 'mistral',
}: {
  send: (web: boolean) => void;
  provider?: string;
}) {
  const definition = providerById(provider)!;
  const web = useWebSearch(
    { available: true, definition, model: 'model', baseUrl: definition.defaultBaseUrl },
    false,
  );
  return (
    <>
      {web.control}
      <button onClick={() => send(web.consume())}>Send</button>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('requires both the setting and one deliberate click per Mistral lookup', async () => {
  expect(migrateSettings({}).mistralWebSearch).toBe(false);
  const send = vi.fn();
  await useSettingsStore.getState().update({ mistralWebSearch: true });
  const app = render(<Composer send={send} provider="openai" />);
  expect(screen.queryByText('Web')).toBeNull();
  app.rerender(<Composer send={send} />);
  const web = screen.getByText('Web');
  expect(web.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(web);
  expect(web.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByText('Send'));
  fireEvent.click(screen.getByText('Send'));
  expect(send.mock.calls).toEqual([[true], [false]]);
});

it('opens a cited URL only when the student clicks its source', () => {
  const open = vi.spyOn(externalLinks, 'open').mockResolvedValue(undefined);
  const url = 'https://example.org/study';
  render(<WebSources sources={[{ title: 'Study', url }]} />);
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /example.org/ }));
  expect(open).toHaveBeenCalledWith(url);
});
