import { afterEach, describe, expect, it } from 'vitest';
import { measured, measureSince } from './perf';
import { countAssetImages } from '@/editor/imageTiming';
import type { NoteDoc } from '@/lib/schema';

afterEach(() => performance.clearMeasures());

describe('year-library performance entries', () => {
  it('records a named measure with its detail', () => {
    measureSince('notabene-export', performance.now() - 5, { format: 'pdf' });
    const [entry] = performance.getEntriesByName('notabene-export');
    expect(entry?.duration).toBeGreaterThanOrEqual(0);
    expect((entry as PerformanceMeasure).detail).toEqual({ format: 'pdf' });
  });

  it('measures work that fails, and still lets the failure through', async () => {
    await expect(
      measured('notabene-backup-write', () => Promise.reject(new Error('disk full'))),
    ).rejects.toThrow('disk full');
    expect(performance.getEntriesByName('notabene-backup-write')).toHaveLength(1);
  });

  it('does not grow without end for an entry made on every keystroke', () => {
    for (let index = 0; index < 1_200; index += 1)
      measureSince('notabene-keystroke-paint', performance.now());
    expect(
      performance.getEntriesByName('notabene-keystroke-paint').length,
    ).toBeLessThanOrEqual(500);
  });

  it('counts the stored images a note switch waits for', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'image', attrs: { assetId: 'a' } },
        { type: 'image', attrs: { src: 'https://example.com/x.png' } },
        { type: 'blockquote', content: [{ type: 'image', attrs: { assetId: 'b' } }] },
      ],
    } as unknown as NoteDoc;
    expect(countAssetImages(doc)).toBe(2);
  });
});
