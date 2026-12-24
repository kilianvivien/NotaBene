import type { DocumentStep, EditorChange } from '@/lib/adapters/library/wire.generated';
import type { DocNode, Note } from '@/lib/schema';

// ProseMirror shares unchanged nodes. For new objects (e.g. a document map
// move), compare JSON values independently of the order of object keys.
export function sameValue(a: unknown, b: unknown): boolean {
  return equal(a, b);
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

/** Whether two revisions hold the same title and text, whatever else (tags,
 * course, archive) moved between them. Key order is not content. */
export function sameContent(a: Note, b: Note): boolean {
  return a.title === b.title && sameDoc(a.doc, b.doc);
}

export function sameDoc(a: Note['doc'], b: Note['doc']): boolean {
  return equal(a, b);
}

/** Whether a save added, removed or touched a block that mentions a task.
 * ProseMirror shares unchanged blocks, so only the edited ones are walked. */
export function taskMentionsMoved(a: Note['doc'], b: Note['doc']): boolean {
  const mentions = (node: DocNode): boolean =>
    node.type === 'taskRef' || (node.content?.some(mentions) ?? false);
  const before = new Set(a.content);
  const after = new Set(b.content);
  return (
    b.content.some((block) => !before.has(block) && mentions(block)) ||
    a.content.some((block) => !after.has(block) && mentions(block))
  );
}

function textStep(path: number[], before: string, after: string): DocumentStep {
  let from = 0;
  while (from < before.length && before[from] === after[from]) from++;
  // Two different emoji can have the same leading or trailing surrogate.
  const insidePair = (s: string, i: number) =>
    i > 0 && /[\uDC00-\uDFFF]/.test(s.charAt(i));
  if (insidePair(before, from)) from--;
  let to = before.length,
    end = after.length;
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to--;
    end--;
  }
  if (insidePair(before, to)) {
    to++;
    end++;
  }
  return { kind: 'text', path, from, to, insert: after.slice(from, end) };
}

function diff(before: DocNode, after: DocNode, path: number[], steps: DocumentStep[]) {
  if (before === after) return;
  if (!equal(before.attrs, after.attrs))
    steps.push({ kind: 'attrs', path, attrs: after.attrs ?? null });
  if (before.text !== after.text) steps.push(textStep(path, before.text!, after.text!));
  const left = before.content,
    right = after.content;
  if (!left || !right || left === right) return;
  let start = 0;
  while (start < left.length && equal(left[start], right[start])) start++;
  let end = left.length,
    nextEnd = right.length;
  while (end > start && nextEnd > start && equal(left[end - 1], right[nextEnd - 1])) {
    end--;
    nextEnd--;
  }
  if (end !== nextEnd) {
    steps.push({
      kind: 'content',
      path,
      from: start,
      to: end,
      insert: right.slice(start, nextEnd),
    });
    return;
  }
  for (let i = start; i < end; i++) {
    const a = left[i]!,
      b = right[i]!;
    if (a === b) continue;
    if (
      a.type !== b.type ||
      !equal(a.marks, b.marks) ||
      !!a.content !== !!b.content ||
      (a.text === undefined) !== (b.text === undefined) ||
      (a.type !== 'text' && a.text !== b.text)
    ) {
      steps.push({ kind: 'content', path, from: i, to: i + 1, insert: [b] });
    } else {
      diff(a, b, [...path, i], steps);
    }
  }
}

/** Journal and save batches are independently replayable on the durable
 * revision. A dropped or failed journal write never affects the next save. */
export function editorChange(base: Note, note: Note): EditorChange {
  const steps: DocumentStep[] = [];
  diff(base.doc, note.doc, [], steps);
  return {
    noteId: note.id,
    baseUpdatedAt: base.updatedAt,
    title: base.title === note.title ? null : note.title,
    steps,
  };
}
