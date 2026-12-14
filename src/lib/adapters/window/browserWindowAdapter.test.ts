import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserWindowAdapter } from './browserWindowAdapter';

describe('browserWindowAdapter.onReduceTransparency', () => {
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });

  it('reports the media query now and on change, and stops on unsubscribe', async () => {
    let matches = false;
    let onChange: (() => void) | undefined;
    const removeEventListener = vi.fn();
    window.matchMedia = vi.fn(() => ({
      get matches() {
        return matches;
      },
      addEventListener: (_: string, listener: () => void) => {
        onChange = listener;
      },
      removeEventListener,
    })) as unknown as typeof window.matchMedia;

    const seen: boolean[] = [];
    const stop = await browserWindowAdapter.onReduceTransparency((reduce) =>
      seen.push(reduce),
    );
    matches = true;
    onChange?.();
    stop();

    expect(window.matchMedia).toHaveBeenCalledWith(
      '(prefers-reduced-transparency: reduce)',
    );
    expect(seen).toEqual([false, true]);
    expect(removeEventListener).toHaveBeenCalledWith('change', onChange);
  });

  it('answers "no preference" where the browser has no matchMedia', async () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia;
    const seen: boolean[] = [];
    const stop = await browserWindowAdapter.onReduceTransparency((reduce) =>
      seen.push(reduce),
    );
    stop();
    expect(seen).toEqual([false]);
  });
});
