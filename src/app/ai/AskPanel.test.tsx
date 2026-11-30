import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as commands from '@/lib/commands';
import { emptyDoc, type Note } from '@/lib/schema';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { AskPanel } from './AskPanel';

vi.mock('./useAiAvailability', () => ({
  useAiAvailability: () => ({
    available: true,
    definition: { id: 'test', label: 'Test provider' },
    baseUrl: 'https://example.test',
    model: 'test-model',
  }),
  isLocalAvailability: () => false,
}));

const NOTE = {
  id: 'note-1',
  title: 'Elasticity',
  courseId: null,
  doc: emptyDoc(),
} as unknown as Note;

beforeEach(() => {
  // jsdom lays nothing out; the panel follows the stream with this.
  Element.prototype.scrollIntoView = vi.fn();
  useEditorStore.setState({ note: NOTE });
  useAiStore.setState({
    agentMode: false,
    askMode: 'note',
    askScope: 'note',
    threads: {},
    running: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AskPanel', () => {
  it('turns AI knowledge on and off from the composer', () => {
    render(<AskPanel noteId="note-1" />);
    const knowledge = screen.getByRole('switch', { name: /^Answer sources/ });
    expect(knowledge.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(knowledge);
    expect(useAiStore.getState().askMode).toBe('knowledge');
    expect(
      screen
        .getByRole('switch', { name: /^Answer sources/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('asks a starter question at once, from its card', async () => {
    const ask = vi.spyOn(commands, 'askAboutNotesCommand').mockResolvedValue({
      ok: true,
      value: { answer: 'Three points.', sources: [], droppedCount: 0 },
    } as Awaited<ReturnType<typeof commands.askAboutNotesCommand>>);
    render(<AskPanel noteId="note-1" />);

    fireEvent.click(screen.getByRole('button', { name: /Quiz me/ }));
    await waitFor(() =>
      expect(ask).toHaveBeenCalledWith(
        expect.objectContaining({
          question: 'Quiz me on this',
          scope: 'note',
          mode: 'note',
        }),
        expect.anything(),
      ),
    );
    expect(await screen.findByText('Three points.')).not.toBeNull();
    // Only an answer that may use the model's own knowledge is marked as one.
    expect(screen.queryByRole('img', { name: 'Notes + AI knowledge' })).toBeNull();
  });

  it('hands over to the agent from its tab', () => {
    render(<AskPanel noteId="note-1" />);
    expect(screen.getByRole('button', { name: 'Ask', pressed: true })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
    expect(useAiStore.getState().agentMode).toBe(true);
  });
});
