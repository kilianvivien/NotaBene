import { describe, expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import { applyDeltaContent } from '@/lib/mcp/toolHandlers';
import { BASE, CASES } from '@/lib/mcp/fixtures/blockPatchCases';
import { alignBlocks, applyOps, opsFromEdit, rebaseOps, type BodyEdit } from './coedit';

const blocks = (markdown: string) => markdownToDoc(markdown).content;
const text = (content: ReturnType<typeof blocks>) =>
  content.map((block) => JSON.stringify(block).match(/"text":"([^"]*)"/)?.[1] ?? '');

function merge(base: string, edit: BodyEdit, target: string) {
  const from = blocks(base);
  const onto = blocks(target);
  const ops = opsFromEdit(from, edit);
  if (!ops.ok) throw new Error(ops.message);
  const moved = rebaseOps(ops.ops, alignBlocks(from, onto), onto.length);
  return moved.ok ? text(applyOps(onto, moved.ops)) : moved.blocked;
}

describe('the block merge for an agent edit', () => {
  it('applies every edit exactly as the handler does', () => {
    for (const edit of CASES) {
      const expected = applyDeltaContent(BASE, edit);
      const ops = opsFromEdit(BASE, edit);
      if (!expected.ok) {
        expect(ops).toEqual({ ok: false, message: expected.message });
        continue;
      }
      expect(ops.ok).toBe(true);
      if (ops.ok) expect(applyOps(BASE, ops.ops)).toEqual(expected.value);
    }
  });

  it('aligns blocks whatever the order of their keys', () => {
    const a = [{ type: 'paragraph', attrs: { x: 1, y: 2 } }];
    const b = [{ attrs: { y: 2, x: 1 }, type: 'paragraph' }];
    expect(alignBlocks(a, b)).toEqual([0]);
  });

  it('lands beside what the student typed meanwhile', () => {
    // The student added a paragraph between the agent's read and its write.
    const base = 'One\n\nTwo\n\nThree';
    const now = 'One\n\nMine\n\nTwo\n\nThree';
    expect(
      merge(base, { patches: [{ index: 1, action: 'replace', markdown: 'Deux' }] }, now),
    ).toEqual(['One', 'Mine', 'Deux', 'Three']);
    expect(
      merge(base, { patches: [{ index: 2, action: 'insert', markdown: 'Agent' }] }, now),
    ).toEqual(['One', 'Mine', 'Two', 'Agent', 'Three']);
    expect(merge(base, { appendMarkdown: 'End', prependMarkdown: 'Start' }, now)).toEqual(
      ['Start', 'One', 'Mine', 'Two', 'Three', 'End'],
    );
  });

  it('inserts after the last block the student left alone', () => {
    const base = 'One\n\nTwo\n\nThree';
    const now = 'One\n\nTwo, edited\n\nThree';
    expect(
      merge(base, { patches: [{ index: 1, action: 'insert', markdown: 'Agent' }] }, now),
    ).toEqual(['One', 'Agent', 'Two, edited', 'Three']);
    expect(merge(base, { patches: [{ index: 2, action: 'remove' }] }, now)).toEqual([
      'One',
      'Two, edited',
    ]);
  });

  it('yields on a block the student also changed', () => {
    const base = 'One\n\nTwo\n\nThree';
    expect(
      merge(
        base,
        { patches: [{ index: 1, action: 'replace', markdown: 'Deux' }] },
        'One\n\nTwo!\n\nThree',
      ),
    ).toEqual([1]);
    expect(
      merge(base, { patches: [{ index: 2, action: 'remove' }] }, 'One\n\nTwo'),
    ).toEqual([2]);
    // A whole replacement needs the note as the agent read it.
    expect(merge(base, { content: blocks('New') }, 'One\n\nTwo\n\nThree')).toEqual([
      'New',
    ]);
    expect(
      merge(base, { content: blocks('New') }, 'One\n\nTwo\n\nThree\n\nFour'),
    ).toEqual([0]);
    expect(merge(base, { content: blocks('New') }, 'One\n\nTwo!\n\nThree')).toEqual([1]);
  });
});
