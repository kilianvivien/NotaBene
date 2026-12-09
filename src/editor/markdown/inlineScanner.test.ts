import { describe, expect, it } from 'vitest';
import { inlineMatches } from '.';

/** The regex the scanner replaced: the oracle it must agree with, match for
 * match. It stays here because it is quadratic on a line of unclosed `[`. */
const ORACLE =
  /(\[\[([^|\]]+)(?:\|([^\]]+))?\]\]|\[task:([^|\]]+)\|([^\]]*)\]|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|==([^=]+)==|`([^`]+)`|\$([^$\n]+)\$|\*([^*\n]+)\*|_([^_\n]+)_|\[\^([^\]]+)\])/g;

function oracle(source: string) {
  return [...source.matchAll(ORACLE)].map((match) => ({
    index: match.index,
    end: match.index + match[0].length,
    groups: [...match],
  }));
}

function scanned(source: string) {
  return inlineMatches(source);
}

/** mulberry32, so a failure reproduces from its seed. */
function generator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  '[',
  ']',
  '[[',
  ']]',
  '|',
  '(',
  ')',
  '*',
  '**',
  '=',
  '==',
  '`',
  '$',
  '_',
  '^',
  '[^',
  '[task:',
  '\n',
  'a',
  'word',
  ' ',
  'é',
  '😀',
];

describe('inline scanner', () => {
  it('finds exactly what the regex found, on generated text', () => {
    const random = generator(Number(process.env.INLINE_SEED ?? 7));
    for (let round = 0; round < 20_000; round++) {
      const length = 1 + Math.floor(random() * 24);
      let source = '';
      for (let piece = 0; piece < length; piece++) {
        source += PIECES[Math.floor(random() * PIECES.length)];
      }
      const expected = oracle(source);
      const actual = scanned(source);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        expect({ source, actual }).toEqual({ source, actual: expected });
      }
    }
  });

  it('agrees on the inline vocabulary written out', () => {
    const source =
      'See [[Week 4|n-1]] and [[Physics/Week 4#Damping|the damping]], [task:t1|Read], ' +
      '[the paper](https://example.org/a_(b)), **bold**, ==mark==, `x*y`, $e^{i\\pi}$, ' +
      '*it* _it_ [^fn-1] and a lone [ or ** or $ to close nothing.';
    expect(scanned(source)).toEqual(oracle(source));
  });

  it('stays linear on a line of unclosed brackets', () => {
    for (const source of [
      '['.repeat(200_000),
      '[['.repeat(100_000),
      '[a]('.repeat(50_000),
    ]) {
      const started = performance.now();
      expect(scanned(source)).toEqual([]);
      // The regex took over half a second on a tenth of this.
      expect(performance.now() - started).toBeLessThan(1_000);
    }
  });
});
