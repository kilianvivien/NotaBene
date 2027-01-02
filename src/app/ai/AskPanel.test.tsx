import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as commands from '@/lib/commands';
import { reportStage } from '@/lib/ai';
import * as hits from '@/lib/commands/pdfIndexCommands';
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
      value: {
        answer: 'Three points.',
        cited: 'Three points.',
        citations: [],
        sources: [],
        droppedCount: 0,
      },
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

  it('opens the passage a reference names', async () => {
    const node = {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Demand barely moves.' }],
    };
    vi.spyOn(commands, 'askAboutNotesCommand').mockResolvedValue({
      ok: true,
      value: {
        answer: 'It is inelastic.',
        cited: 'It is inelastic.[^1]',
        citations: [{ noteId: 'note-1', title: 'Elasticity', index: 4, node }],
        sources: [],
        droppedCount: 0,
      },
    });
    const open = vi.spyOn(hits, 'openSearchHitCommand').mockResolvedValue();
    render(<AskPanel noteId="note-1" />);
    fireEvent.click(screen.getByRole('button', { name: /Quiz me/ }));

    const reference = await screen.findByRole('button', {
      name: 'Passage 1, in “Elasticity”',
    });
    expect(reference.title).toContain('Demand barely moves.');
    fireEvent.click(reference);
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith({
        id: 'note-1',
        passage: { title: 'Elasticity', index: 4, node },
      }),
    );
  });

  it('stops at once, keeping what had arrived without its unchecked numbers', async () => {
    let release = () => {};
    const ask = vi
      .spyOn(commands, 'askAboutNotesCommand')
      .mockImplementation(async (_, options) => {
        reportStage(options?.signal, 'searching');
        await new Promise<void>((resolve) => (release = resolve));
        options?.onToken?.('too late');
        return { ok: false, code: 'cancelled', message: 'cancelled' };
      });
    render(<AskPanel noteId="note-1" />);
    fireEvent.click(screen.getByRole('button', { name: /Quiz me/ }));
    expect(await screen.findByText('Searching your notes…')).toBeTruthy();

    act(() => ask.mock.calls[0]![1]!.onToken!('Half an answer.[^2] And [^'));
    expect(screen.getByText('Half an answer. And')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    // The provider has not let go yet.
    expect(useAiStore.getState().running).toBeNull();
    const turns = () => useAiStore.getState().threads['note-1']!['note|note']!;
    expect(turns().turns.at(-1)).toEqual({
      role: 'assistant',
      content: 'Half an answer. And',
    });
    await act(async () => release());
    expect(turns().turns).toHaveLength(2);
    expect(turns().streaming).toBe('');
  });

  it('hands over to the agent from its tab', () => {
    render(<AskPanel noteId="note-1" />);
    expect(screen.getByRole('button', { name: 'Ask', pressed: true })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
    expect(useAiStore.getState().agentMode).toBe(true);
  });
});
