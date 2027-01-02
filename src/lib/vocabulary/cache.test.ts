import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memoryLibraryAdapter as library } from '@/lib/adapters/library/memoryLibraryAdapter';
import { noteTyping } from '@/lib/utils/typing';
import {
  ensureCompletionIndex,
  invalidateVocabulary,
  resetVocabularyCache,
} from './cache';

beforeEach(() => {
  vi.useFakeTimers();
  library.reset();
  resetVocabularyCache();
});
afterEach(() => vi.useRealTimers());

it('refreshes at a pause, but never makes a first or changed vocabulary wait', async () => {
  const reads = vi.spyOn(library, 'listNoteTexts');
  const typeFor = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      noteTyping();
      await vi.advanceTimersByTimeAsync(1_000);
    }
  };

  noteTyping();
  void ensureCompletionIndex(null);
  await typeFor(3);
  expect(reads).toHaveBeenCalledTimes(1);

  invalidateVocabulary(null);
  void ensureCompletionIndex(null);
  await typeFor(3);
  expect(reads).toHaveBeenCalledTimes(2);

  void ensureCompletionIndex(null, 0);
  await typeFor(5);
  expect(reads).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(reads).toHaveBeenCalledTimes(3);
});
