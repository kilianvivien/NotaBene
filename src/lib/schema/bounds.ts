/**
 * The size of a value, checked before Zod walks it.
 *
 * Zod 3 read a `.max()` after visiting every element and made an issue for
 * each bad one: two megabytes of `[0,0,…]` sent as a note's document took nine
 * seconds. Zod 4.6.6, which NotaBene now uses, stops early at a bounded array
 * but still walks an unbounded one, which is what a library and a document are
 * made of — so the upgrade did not replace this (GHSA-mrhx-c7xc-m3w5, plan §3
 * item 12).
 *
 * Iterative, and it stops at the first limit passed: the check must not be the
 * thing it protects against.
 */
export interface Bounds {
  /** Entries in any one array, or keys in any one object. */
  items: number;
  /** Values in all. */
  values: number;
  depth: number;
}

/** A tool call, from an MCP client or the agent. A thesis-length note is some
 * twenty thousand values; this leaves room for drawings, whose strokes are
 * stored point by point. */
export const TOOL_CALL_BOUNDS: Bounds = { items: 20_000, values: 300_000, depth: 100 };

/** One JSON document from a model, which its output limit makes far smaller. */
export const MODEL_JSON_BOUNDS: Bounds = { items: 10_000, values: 100_000, depth: 100 };

/** What a speech service or a model list answers. */
export const PROVIDER_JSON_BOUNDS: Bounds = {
  items: 100_000,
  values: 1_000_000,
  depth: 100,
};

/** A whole library. Only one array's length is bounded: the total is as large
 * as the student's notes are, and refusing a real backup is the worse failure. */
export const LIBRARY_BOUNDS: Bounds = {
  items: 250_000,
  values: Number.POSITIVE_INFINITY,
  depth: 500,
};

/** What is too large about a value, or `null`. */
export function overBounds(value: unknown, bounds: Bounds): string | null {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let seen = 0;
  for (let next = stack.pop(); next; next = stack.pop()) {
    seen += 1;
    if (seen > bounds.values) return `more than ${bounds.values} values`;
    if (typeof next.value !== 'object' || next.value === null) continue;
    if (next.depth >= bounds.depth) return `nested more than ${bounds.depth} deep`;
    const children = Array.isArray(next.value) ? next.value : Object.values(next.value);
    if (children.length > bounds.items) {
      return `a list of ${children.length} entries (the limit is ${bounds.items})`;
    }
    const depth = next.depth + 1;
    for (const child of children) {
      // Leaves are counted, never queued: most values are text and numbers.
      if (typeof child === 'object' && child !== null)
        stack.push({ value: child, depth });
      else seen += 1;
    }
  }
  return seen > bounds.values ? `more than ${bounds.values} values` : null;
}
