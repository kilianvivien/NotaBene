import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as commands from '@/lib/commands';
import { emptyDoc, type Note } from '@/lib/schema';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import * as passages from '@/lib/commands/pdfIndexCommands';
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
      value: { answer: 'Three points.', citations: [], sources: [], droppedCount: 0 },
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

  it('opens the cited passage from its number, and copies prose without it', async () => {
    const citation = { noteId: 'n2', title: 'Forces', block: 3, text: 'A push.' };
    vi.spyOn(commands, 'askAboutNotesCommand').mockResolvedValue({
      ok: true,
      value: {
        answer: 'A **force pushes[#1]**. This has no source. `a[#1]`',
        citations: [citation],
        sources: [],
        droppedCount: 0,
      },
    });
    const open = vi.spyOn(passages, 'openCitationCommand').mockResolvedValue();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<AskPanel noteId="note-1" />);
    fireEvent.click(screen.getByRole('button', { name: /Quiz me/ }));

    const marks = await screen.findAllByRole('button', { name: 'Source 1: Forces' });
    expect(marks).toHaveLength(1);
    fireEvent.click(marks[0]!);
    expect(open).toHaveBeenCalledWith(citation);

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText.mock.calls[0]?.[0]).toContain('A **force pushes**. This has');
    vi.unstubAllGlobals();
  });

  it('hands over to the agent from its tab', () => {
    render(<AskPanel noteId="note-1" />);
    expect(screen.getByRole('button', { name: 'Ask', pressed: true })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
    expect(useAiStore.getState().agentMode).toBe(true);
  });
});
