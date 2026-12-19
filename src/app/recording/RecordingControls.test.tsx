import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recorder } from '@/lib/adapters';
import { runAppCommand } from '@/lib/commands';
import { createNote } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { useRecordingStore } from '@/lib/state/recordingStore';
import { useDictationStore } from '@/lib/state/dictationStore';
import i18n from '@/lib/i18n';
import { RecordButton } from './RecordingControls';

vi.mock('@/lib/commands', () => ({ runAppCommand: vi.fn(async () => {}) }));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.spyOn(recorder, 'supported').mockReturnValue(true);
  await i18n.changeLanguage('en');
  useRecordingStore.setState({ status: 'idle' });
  useDictationStore.setState({ status: 'idle', startedAt: null });
  useLibraryAccessStore.setState({ status: null });
  useEditorStore.setState({ note: createNote({ title: 'Lecture' }) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('microphone split button', () => {
  it('records on a single click, with nothing to hold', () => {
    render(<RecordButton />);
    const mic = screen.getByRole('button', { name: /Record audio/ });
    fireEvent.click(mic);
    expect(runAppCommand).toHaveBeenCalledExactlyOnceWith('recording.toggle');
  });

  it('offers live dictation from the chevron, and says where the audio goes', () => {
    render(<RecordButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Recording options' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByText(/sends microphone audio to Mistral/)).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /Live dictation/ }));
    expect(runAppCommand).toHaveBeenCalledExactlyOnceWith('recording.dictation');
  });

  it('becomes the Stop control while dictating', () => {
    useDictationStore.setState({ status: 'listening', startedAt: Date.now() });
    render(<RecordButton />);
    expect(screen.queryByRole('button', { name: 'Recording options' })).toBeNull();
    fireEvent.click(screen.getByRole('button'));
    expect(runAppCommand).toHaveBeenCalledExactlyOnceWith('recording.dictation');
  });

  it('is unavailable without an open note', () => {
    act(() => useEditorStore.setState({ note: null }));
    render(<RecordButton />);
    for (const button of screen.getAllByRole('button'))
      expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
