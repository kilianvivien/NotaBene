import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { acp } from '@/lib/adapters';
import '@/lib/i18n';
import type { AcpChat, AcpLine } from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import OwnAgentChat from './OwnAgentChat';

const change = (always: boolean, answer: 'open' | 'done'): AcpLine['body'] => ({
  kind: 'change',
  answer,
  error: null,
  card: {
    id: 'change-1',
    tool: 'update_note',
    always,
    change: {
      notes: [{ id: 'n', title: 'Entropy' }],
      task: null,
      courses: [],
      hunks: [{ at: 0, before: ['Old words'], after: ['New words'] }],
      arguments: {},
    },
  },
});

const show = (state: AcpChat['state'], ...bodies: AcpLine['body'][]) => {
  const lines = bodies.map((body, index) => ({ id: index + 1, runId: 'turn', body }));
  useAcpStore.setState({
    chat: {
      ...{ id: 'chat-1', engine: 'vibe', name: 'Mistral Vibe', version: 1 },
      ...{ state, error: null, signIn: [], waiting: [], lines },
    },
  });
  render(<OwnAgentChat scope={{ kind: 'library' }} onBack={() => {}} />);
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(acp, 'engines').mockResolvedValue([]);
});

it('shows the change itself, and answers with the choice made', async () => {
  const answer = vi.spyOn(acp, 'answer').mockResolvedValue(true);
  show('working', change(false, 'open'));
  expect(screen.getByText('Old words')).toBeTruthy();
  expect(screen.getByText('New words')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Allow for this chat' }));
  expect(answer).toHaveBeenCalledWith('chat-1', 'change-1', 'chat');
});

it('never offers the whole chat for what is always asked, or for its own tools', () => {
  show('working', change(true, 'open'), {
    kind: 'ask',
    ask: 'ask-1',
    title: 'bash',
    detail: 'rm -rf ~',
    cut: false,
    answer: 'open',
  });
  expect(screen.getByText('rm -rf ~')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Allow for this chat' })).toBeNull();
});

it('puts back what was not sent, and offers undo only after the turn', async () => {
  vi.spyOn(acp, 'stop').mockResolvedValue(['Also this']);
  show('working', change(false, 'done'));
  const undo = screen.getByRole('button', { name: 'Undo the last turn’s changes' });
  expect(undo).toHaveProperty('disabled', true);
  await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(await screen.findByDisplayValue('Also this')).toBeTruthy();
});
