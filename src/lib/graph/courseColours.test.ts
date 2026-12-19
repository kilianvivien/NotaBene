import { describe, expect, it } from 'vitest';
import { COURSE_COLORS } from '@/lib/schema';
import { distinctCourseColours, leastUsedColour } from './courseColours';

describe('course colours', () => {
  it('starts a new course on the colour used least, the earliest on a tie', () => {
    expect(leastUsedColour([])).toBe(COURSE_COLORS[0]);
    expect(leastUsedColour([COURSE_COLORS[0], COURSE_COLORS[1]])).toBe(COURSE_COLORS[2]);
    expect(leastUsedColour([...COURSE_COLORS, COURSE_COLORS[0].toUpperCase()])).toBe(
      COURSE_COLORS[1],
    );
  });

  it('keeps the first course its colour and shades each later one differently', () => {
    const blue = COURSE_COLORS[0];
    const shades = distinctCourseColours([
      { id: 'a', color: blue },
      { id: 'b', color: blue },
      { id: 'c', color: blue },
      { id: 'd', color: COURSE_COLORS[1] },
    ]);
    expect(shades.get('a')).toBe(blue);
    expect(shades.get('d')).toBe(COURSE_COLORS[1]);
    const all = new Set(['a', 'b', 'c'].map((id) => shades.get(id)));
    expect(all.size).toBe(3);
    for (const id of ['b', 'c']) expect(shades.get(id)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('keeps five courses of any one palette colour visibly apart', () => {
    const rgb = (hex: string) =>
      [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    for (const colour of COURSE_COLORS) {
      const shades = [
        ...distinctCourseColours(
          [0, 1, 2, 3, 4].map((rank) => ({ id: String(rank), color: colour })),
        ).values(),
      ].map(rgb);
      for (let i = 0; i < shades.length; i++) {
        for (let j = i + 1; j < shades.length; j++) {
          const [a, b] = [shades[i]!, shades[j]!];
          const distance = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
          expect(distance, `${colour} shades ${i} and ${j}`).toBeGreaterThan(35);
        }
      }
    }
  });

  it('leaves a colour it cannot read as it is', () => {
    const shades = distinctCourseColours([
      { id: 'a', color: 'teal' },
      { id: 'b', color: 'teal' },
    ]);
    expect(shades.get('b')).toBe('teal');
  });
});
