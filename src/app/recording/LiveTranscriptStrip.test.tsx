import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useLiveTranscriptStore } from '@/lib/state/liveTranscriptStore';
import { LiveTranscriptStrip } from './LiveTranscriptStrip';

const line = (text: string, start: number) => ({
  type: 'final' as const,
  text,
  start,
  end: start + 1,
  words: [],
});

beforeEach(() => useLiveTranscriptStore.getState().clear());

describe('LiveTranscriptStrip', () => {
  it('is absent when live text is off, and on another note', () => {
    const { container, rerender } = render(<LiveTranscriptStrip noteId="note-1" />);
    expect(container.firstChild).toBeNull();
    useLiveTranscriptStore.getState().begin('rec-1', 'note-2');
    rerender(<LiveTranscriptStrip noteId="note-1" />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the last lines in the text colour and the undecided words muted', () => {
    const store = useLiveTranscriptStore.getState();
    store.begin('rec-1', 'note-1');
    store.ready();
    for (let index = 0; index < 5; index += 1)
      store.final(line(`Line ${index}`, index * 10));
    store.heard('and now');
    render(<LiveTranscriptStrip noteId="note-1" />);
    expect(screen.queryByText('Line 1')).toBeNull();
    expect(screen.getByText('Line 4')).not.toBeNull();
    expect(screen.getByText('and now').className).toContain('nb-live-volatile');
    fireEvent.click(screen.getByRole('button', { name: 'Show all live text' }));
    expect(screen.getByText('Line 0')).not.toBeNull();
  });

  it('never takes the caret from the note being typed', () => {
    const store = useLiveTranscriptStore.getState();
    store.begin('rec-1', 'note-1');
    store.final(line('Said', 0));
    render(<LiveTranscriptStrip noteId="note-1" />);
    const button = screen.getByText('Said').closest('button')!;
    // A prevented mousedown is what keeps focus where it was.
    expect(fireEvent.mouseDown(button)).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true'); // not playable yet
  });

  it('says live text stopped, and that the recording continues', () => {
    const store = useLiveTranscriptStore.getState();
    store.begin('rec-1', 'note-1');
    store.failed('ASR_LIVE_CRASHED');
    render(<LiveTranscriptStrip noteId="note-1" />);
    expect(screen.getByRole('status').textContent).toBe(
      'Live text stopped: the speech recogniser stopped unexpectedly. The recording continues.',
    );
  });
});
