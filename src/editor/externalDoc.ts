/**
 * A document that changed outside the editor — an agent's block landing in
 * the note the student is typing in (`docs/m3-coediting.md` §4) — applied as
 * the blocks that differ, not as a new document. Replacing only those blocks
 * keeps the caret and the selection where they were. The store waits for an
 * IME composition to end before an agent writes (`applyAgentEdit`); one that
 * starts during the save is cut short rather than the write held back, since
 * the editor would otherwise report its own older blocks as the student's.
 */
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { alignBlocks } from '@/lib/notes/coedit';
import type { DocNode, NoteDoc } from '@/lib/schema';

/** Marks the transaction as someone else's write: the editor does not report
 * it back as the student's change, and extensions that react to typing
 * (completion, lecture anchors) leave it alone through `addToHistory`. */
export const EXTERNAL_WRITE = 'nbExternalWrite';

export type PatchOutcome = 'applied' | 'unsupported';

export function patchTopLevelBlocks(
  editor: Editor,
  doc: NoteDoc,
  cache: WeakMap<ProseMirrorNode, DocNode>,
): PatchOutcome {
  const root = editor.state.doc;
  const children: ProseMirrorNode[] = [];
  const offsets: number[] = [];
  root.forEach((child, offset) => {
    children.push(child);
    offsets.push(offset);
  });
  offsets.push(root.content.size);
  // The editor's own blocks are the store's objects for every block it
  // emitted, so most of the alignment is identity.
  const current = children.map(
    (child) => cache.get(child) ?? (child.toJSON() as DocNode),
  );
  const map = alignBlocks(current, doc.content);

  const segments: { from: number; to: number; blocks: DocNode[] }[] = [];
  let previous = -1;
  let previousTarget = -1;
  for (let index = 0; index <= children.length; index++) {
    const target = index < children.length ? map[index] : doc.content.length;
    if (target == null) continue;
    if (index > previous + 1 || target > previousTarget + 1)
      segments.push({
        from: previous + 1,
        to: index,
        blocks: doc.content.slice(previousTarget + 1, target),
      });
    previous = index;
    previousTarget = target!;
  }
  if (!segments.length) return 'unsupported';

  try {
    const tr = editor.state.tr;
    for (const { from, to, blocks } of segments.reverse()) {
      const nodes = blocks.map((block) => editor.schema.nodeFromJSON(block));
      tr.replaceWith(offsets[from]!, offsets[to]!, nodes);
    }
    tr.setMeta('addToHistory', false).setMeta(EXTERNAL_WRITE, true);
    editor.view.dispatch(tr);
  } catch {
    return 'unsupported';
  }
  // The editor may append a block of its own after the document (StarterKit's
  // trailing paragraph after a list or code block), as it does on setContent.
  const after = editor.state.doc;
  if (after.childCount < doc.content.length) return 'unsupported';
  for (let index = 0; index < doc.content.length; index++) {
    const child = after.child(index);
    if (child.type.name !== doc.content[index]!.type) return 'unsupported';
    cache.set(child, doc.content[index]!);
  }
  return 'applied';
}
