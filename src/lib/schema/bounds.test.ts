import { describe, expect, it } from 'vitest';
import { parseModelJson } from '@/lib/ai';
import { executeToolHandler } from '@/lib/mcp/toolHandlers';
import {
  AiLectureReviewResponseSchema,
  emptyLibrary,
  LIBRARY_BOUNDS,
  MODEL_JSON_BOUNDS,
  overBounds,
  safeImportLibrary,
  TOOL_CALL_BOUNDS,
} from '.';

const zeros = (count: number): number[] => Array.from({ length: count }, () => 0);

function nested(depth: number): unknown {
  let value: unknown = 0;
  for (let level = 0; level < depth; level += 1) value = [value];
  return value;
}

describe('overBounds', () => {
  const bounds = { items: 3, values: 8, depth: 4 };

  it('passes what is within every limit', () => {
    expect(overBounds({ a: [1, 2, 3], b: 'x' }, bounds)).toBeNull();
    expect(overBounds(null, bounds)).toBeNull();
    expect(overBounds('x'.repeat(1_000_000), bounds)).toBeNull();
  });

  it('names the limit passed', () => {
    expect(overBounds([1, 2, 3, 4], bounds)).toContain('list of 4');
    expect(overBounds({ a: 1, b: 2, c: 3, d: 4 }, bounds)).toContain('list of 4');
    expect(overBounds([[1, 2, 3], [1, 2, 3], [1]], bounds)).toContain('8 values');
    expect(overBounds(nested(4), bounds)).toBeNull();
    expect(overBounds(nested(5), bounds)).toContain('4 deep');
  });

  it('survives nesting that would overflow a recursive walk', () => {
    expect(overBounds(nested(200_000), TOOL_CALL_BOUNDS)).toContain('deep');
    expect(
      overBounds(nested(200_000), { ...LIBRARY_BOUNDS, depth: Infinity }),
    ).toBeNull();
  });

  it('has room for a thesis-length note and a library of many years', () => {
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: 'word' }] };
    const doc = { type: 'doc', content: Array.from({ length: 10_000 }, () => paragraph) };
    expect(overBounds({ markdown: undefined, doc }, TOOL_CALL_BOUNDS)).toBeNull();
    expect(overBounds({ snapshots: zeros(200_000) }, LIBRARY_BOUNDS)).toBeNull();
  });
});

describe('the boundaries', () => {
  // Each took between a quarter of a second and nine before the check.
  const bad = zeros(300_000);

  it('a tool call is refused before its arguments are parsed', async () => {
    for (const args of [
      { title: 'x', doc: { type: 'doc', content: bad } },
      { title: 'x', tags: bad },
      nested(5_000),
    ]) {
      const started = performance.now();
      const result = await executeToolHandler('create_note', args, { source: 'agent' });
      expect(result).toMatchObject({ ok: false, code: 'invalid_input' });
      expect(result.ok ? '' : result.message).toContain('too large');
      expect(performance.now() - started).toBeLessThan(150);
    }
  });

  it('a model’s document is refused before its shape is', () => {
    const text = JSON.stringify({ tasks: zeros(MODEL_JSON_BOUNDS.items + 1) });
    expect(() => parseModelJson(AiLectureReviewResponseSchema, text)).toThrow(
      /too large/,
    );
  });

  it('a library is refused with one reason, and an ordinary one is not', () => {
    const huge = { ...emptyLibrary('x'), notes: bad };
    expect(safeImportLibrary(huge)).toEqual({
      ok: false,
      error: expect.stringContaining('too large'),
    });
    expect(safeImportLibrary(emptyLibrary('x')).ok).toBe(true);
  });
});
