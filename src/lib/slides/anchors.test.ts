import { describe, expect, it } from 'vitest';
import { parseSlideAnchor, slideKey } from './anchors';

describe('slide anchors', () => {
  it('reads both forms back to the same anchor', () => {
    const anchor = { attachmentId: 'deck-1', page: 12 };
    expect(parseSlideAnchor(anchor)).toEqual(anchor);
    expect(parseSlideAnchor(slideKey(anchor))).toEqual(anchor);
  });

  it('refuses anything else', () => {
    for (const value of [
      null,
      undefined,
      12,
      'deck-1',
      'deck-1@0',
      'deck 1@2',
      '@2',
      { attachmentId: 'deck-1' },
      { attachmentId: 'deck-1', page: 0 },
      { attachmentId: 'deck-1', page: 1.5 },
      { attachmentId: 'deck"1', page: 1 },
    ]) {
      expect(parseSlideAnchor(value)).toBeNull();
    }
  });
});
