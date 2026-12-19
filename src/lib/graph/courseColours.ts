/**
 * Course colours that can be told apart.
 *
 * The palette has eight colours and a library has more courses than that, so
 * two courses sharing a colour is ordinary. Two things follow. A new course
 * starts on the colour used least so far, rather than always on the first;
 * and the graph, where same-coloured courses sit side by side as patches,
 * draws a later course in a shade of its colour. The stored colour never
 * changes — the sidebar and the course keep what the student chose.
 */
import { COURSE_COLORS } from '@/lib/schema';

/** The palette colour fewest courses use; the earliest of them on a tie. */
export function leastUsedColour(used: readonly string[]): string {
  const count = new Map<string, number>(COURSE_COLORS.map((colour) => [colour, 0]));
  for (const colour of used) {
    const key = colour.toLowerCase();
    if (count.has(key)) count.set(key, count.get(key)! + 1);
  }
  let best: string = COURSE_COLORS[0];
  for (const colour of COURSE_COLORS) {
    if (count.get(colour)! < count.get(best)!) best = colour;
  }
  return best;
}

function toHsl(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())?.[1];
  if (!match) return null;
  const full = match.length === 3 ? [...match].map((d) => d + d).join('') : match;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (max + min) / 2;
  if (max === min) return [0, 0, light];
  const delta = max - min;
  const saturation = light > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  const hue =
    max === r
      ? (g - b) / delta + (g < b ? 6 : 0)
      : max === g
        ? (b - r) / delta + 2
        : (r - g) / delta + 4;
  return [hue * 60, saturation, light];
}

function toHex(hue: number, saturation: number, light: number): string {
  const chroma = (1 - Math.abs(2 * light - 1)) * saturation;
  const h = (((hue % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((h % 2) - 1));
  const [r, g, b] =
    h < 1
      ? [chroma, x, 0]
      : h < 2
        ? [x, chroma, 0]
        : h < 3
          ? [0, chroma, x]
          : h < 4
            ? [0, x, chroma]
            : h < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const m = light - chroma / 2;
  return `#${[r, g, b]
    .map((channel) =>
      Math.round((channel + m) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/**
 * Steps a repeated colour takes: a turn of hue, alternately a little lighter
 * and darker, so the shades stay recognisably the course's colour family
 * while two neighbouring patches no longer look like one course.
 */
const SHADES: [hue: number, light: number][] = [
  [0, 0],
  [-16, 0.14],
  [18, -0.07],
  [-36, -0.12],
  [36, 0.18],
];

/**
 * A display colour per course id, in the given (sidebar) order: the first
 * course with a colour keeps it, later ones get the next shade of it.
 */
export function distinctCourseColours(
  courses: readonly { id: string; color: string }[],
): Map<string, string> {
  const seen = new Map<string, number>();
  const result = new Map<string, string>();
  for (const course of courses) {
    const key = course.color.toLowerCase();
    const rank = seen.get(key) ?? 0;
    seen.set(key, rank + 1);
    const hsl = rank === 0 ? null : toHsl(course.color);
    if (!hsl) {
      result.set(course.id, course.color);
      continue;
    }
    const [hueStep, lightStep] = SHADES[rank % SHADES.length]!;
    // Past the shades, a further turn of the wheel per round.
    const round = Math.floor(rank / SHADES.length);
    // Never so dark that a dot vanishes on the dark stage, nor so light that
    // it does on the light one.
    const light = Math.min(0.78, Math.max(0.44, hsl[2] + lightStep));
    result.set(course.id, toHex(hsl[0] + hueStep + round * 40, hsl[1], light));
  }
  return result;
}
