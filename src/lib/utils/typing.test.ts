import { afterEach, expect, it, vi } from 'vitest';
import { noteTyping, typingRests } from './typing';

afterEach(() => vi.useRealTimers());

it('waits for a pause, however long the typing goes on', async () => {
  vi.useFakeTimers();
  const done = vi.fn();
  noteTyping();
  void typingRests().then(done);
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(1_000);
    noteTyping();
  }
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(done).toHaveBeenCalledOnce();
});
