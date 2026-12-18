import type { Note, NoteDoc } from '@/lib/schema';
import type { BlockOps } from './coedit';
import { sameDoc, sameValue } from './editorSteps';

/** One ephemeral receipt, scoped to the current editor session. Keep the
 * actual positions the agent wrote, even when identical blocks repeat. */
export interface AgentChange {
  name?: string;
  before: Note;
  after: Note;
  blocks: number[];
  structural: boolean;
}

export function agentChange(
  before: Note,
  after: Note,
  ops: BlockOps | null,
  name?: string,
): AgentChange | null {
  const blocks: number[] = [];
  let structural = false;
  if (ops && !sameDoc(before.doc, after.doc)) {
    if (ops.whole) {
      structural = true;
      after.doc.content.forEach((_, i) => blocks.push(i));
    } else {
      let at = 0;
      for (let i = 0; i <= before.doc.content.length; i++) {
        const inserted = ops.inserts.get(i) ?? [];
        if (inserted.length) structural = true;
        for (let j = 0; j < inserted.length; j++) blocks.push(at++);
        const replacement = ops.changes.get(i);
        if (!replacement) {
          at++;
          continue;
        }
        if (replacement.length !== 1) structural = true;
        for (let j = 0; j < replacement.length; j++) blocks.push(at++);
      }
    }
  }
  if (!blocks.length && !structural && before.title === after.title) return null;
  return { before, after, blocks, structural, name };
}

/** Refuse ambiguous positions after a structural edit. For replacements
 * the student can keep typing in every other block. Never revert filing. */
export function undoText(
  change: AgentChange,
  current: Note,
): { title?: string; doc?: NoteDoc } | null {
  const { before, after, blocks, structural } = change;
  const patch: { title?: string; doc?: NoteDoc } = {};
  if (current.id !== after.id) return null;
  if (before.title !== after.title) {
    if (current.title !== after.title) return null;
    patch.title = before.title;
  }
  if (structural) {
    if (!sameDoc(current.doc, after.doc)) return null;
    patch.doc = before.doc;
  } else if (blocks.length) {
    if (current.doc.content.length !== after.doc.content.length) return null;
    const content = current.doc.content.slice();
    for (const i of blocks) {
      if (!sameValue(content[i], after.doc.content[i])) return null;
      content[i] = before.doc.content[i]!;
    }
    patch.doc = { ...current.doc, content };
  }
  return patch;
}
