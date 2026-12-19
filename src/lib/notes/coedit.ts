/**
 * Block merging for an agent's edit to the note the student has open
 * (`docs/m3-coediting.md` §4).
 *
 * The agent read revision R and describes its change against R's blocks.
 * The student may have typed since. The change is first turned into block
 * operations on R, then moved onto the student's latest text through an
 * alignment of the two block lists. An operation on a block the student
 * also changed is never guessed at: it is refused by index, and the agent
 * yields. Insertions always find a place, beside the block they were
 * written next to.
 *
 * Pure: no store, no adapter. `applyAgentEdit` in `editorStore.ts` runs it.
 */
import { markdownToDoc } from '@/editor/markdown';
import type { DocNode } from '@/lib/schema';
import { sameValue } from './editorSteps';

/** Every edit `update_note` can make to a note's body, as its handler
 * receives it. `content` is a whole replacement (Markdown or a document). */
export interface BodyEdit {
  prependMarkdown?: string;
  appendMarkdown?: string;
  patches?: {
    index: number;
    action: 'insert' | 'replace' | 'remove';
    markdown?: string;
  }[];
  content?: DocNode[];
}

/**
 * Block operations against one list of blocks. `inserts[i]` goes before
 * block `i` (`i === length` is the end); `changes[i]` replaces block `i`
 * (an empty list removes it). `whole` replaces everything.
 */
export interface BlockOps {
  inserts: Map<number, DocNode[]>;
  changes: Map<number, DocNode[]>;
  whole?: DocNode[];
}

export type OpsResult = { ok: true; ops: BlockOps } | { ok: false; message: string };

const blocksOf = (markdown: string): DocNode[] => markdownToDoc(markdown).content;

/** The edit as operations on `base`, with `applyDeltaContent`'s order: the
 * prefix before any patch insert at 0, the suffix after any at the end. */
export function opsFromEdit(base: readonly DocNode[], edit: BodyEdit): OpsResult {
  const ops: BlockOps = { inserts: new Map(), changes: new Map() };
  if (edit.content) return { ok: true, ops: { ...ops, whole: edit.content } };
  const insert = (at: number, blocks: DocNode[]) => {
    if (blocks.length) ops.inserts.set(at, [...(ops.inserts.get(at) ?? []), ...blocks]);
  };
  if (edit.prependMarkdown) insert(0, blocksOf(edit.prependMarkdown));
  for (const patch of edit.patches ?? []) {
    if (patch.index > base.length)
      return {
        ok: false,
        message: `block patch index ${patch.index} is outside the note`,
      };
    if (patch.action === 'insert') {
      insert(patch.index, blocksOf(patch.markdown ?? ''));
      continue;
    }
    if (ops.changes.has(patch.index))
      return {
        ok: false,
        message: `block ${patch.index} has more than one replacement or removal`,
      };
    // A replacement or removal of the end position changes nothing, as in
    // `applyNoteBlockPatches`, which never reaches it.
    if (patch.index === base.length) continue;
    ops.changes.set(
      patch.index,
      patch.action === 'replace' ? blocksOf(patch.markdown ?? '') : [],
    );
  }
  if (edit.appendMarkdown) insert(base.length, blocksOf(edit.appendMarkdown));
  return { ok: true, ops };
}

export function applyOps(blocks: readonly DocNode[], ops: BlockOps): DocNode[] {
  if (ops.whole) return [...ops.whole];
  const out: DocNode[] = [];
  for (let index = 0; index <= blocks.length; index++) {
    out.push(...(ops.inserts.get(index) ?? []));
    if (index === blocks.length) break;
    out.push(...(ops.changes.get(index) ?? [blocks[index]!]));
  }
  return out;
}

/** Larger unmatched stretches than this are left unmatched rather than
 * aligned quadratically: an edit there is refused, never misplaced. */
const ALIGN_CELLS = 250_000;

/**
 * For each block of `a`, the index of the same block in `b`, or `null` if
 * it changed. A longest common subsequence under structural equality (key
 * order is not content), after the shared prefix and suffix. `same` defaults
 * to that equality; the editor passes a cheaper one.
 */
export function alignBlocks<T>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean = sameValue,
): (number | null)[] {
  const map: (number | null)[] = a.map(() => null);
  let start = 0;
  while (start < a.length && start < b.length && same(a[start]!, b[start]!)) {
    map[start] = start;
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && same(a[endA - 1]!, b[endB - 1]!)) {
    map[--endA] = --endB;
  }
  const n = endA - start;
  const m = endB - start;
  if (!n || !m || n * m > ALIGN_CELLS) return map;
  // lengths[i][j]: LCS of a[start+i..endA) and b[start+j..endB).
  const lengths = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lengths[i]![j] = same(a[start + i]!, b[start + j]!)
        ? lengths[i + 1]![j + 1]! + 1
        : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (same(a[start + i]!, b[start + j]!)) {
      map[start + i] = start + j;
      i++;
      j++;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i++;
    else j++;
  }
  return map;
}

export type RebaseResult =
  | { ok: true; ops: BlockOps }
  /** Base blocks the student changed that the edit replaces or removes. */
  | { ok: false; blocked: number[] };

/**
 * Move operations on `base` onto `target`, whose blocks `map` aligns
 * (`alignBlocks(base, target)`). An insertion goes before the block it was
 * written before; if the student changed that block, after the last block
 * before it that they did not. A replacement or removal needs its block
 * unchanged. A whole replacement needs every block unchanged and none added.
 */
export function rebaseOps(
  ops: BlockOps,
  map: readonly (number | null)[],
  targetLength: number,
): RebaseResult {
  if (ops.whole) {
    const untouched = targetLength === map.length && map.every((to, from) => to === from);
    if (untouched) return { ok: true, ops };
    const blocked = map.flatMap((to, from) => (to === null ? [from] : []));
    return { ok: false, blocked: blocked.length ? blocked : [0] };
  }
  const blocked = [...ops.changes.keys()].filter((index) => map[index] == null);
  if (blocked.length) return { ok: false, blocked: blocked.sort((x, y) => x - y) };
  const moved: BlockOps = { inserts: new Map(), changes: new Map() };
  const positions = [...ops.inserts.keys()].sort((x, y) => x - y);
  for (const at of positions) {
    const target = insertionPoint(at, map, targetLength);
    moved.inserts.set(target, [
      ...(moved.inserts.get(target) ?? []),
      ...ops.inserts.get(at)!,
    ]);
  }
  for (const [index, blocks] of ops.changes) moved.changes.set(map[index]!, blocks);
  return { ok: true, ops: moved };
}

function insertionPoint(
  at: number,
  map: readonly (number | null)[],
  targetLength: number,
): number {
  if (at === map.length) return targetLength;
  if (at === 0) return 0;
  if (map[at] != null) return map[at]!;
  for (let before = at - 1; before >= 0; before--)
    if (map[before] != null) return map[before]! + 1;
  return 0;
}
