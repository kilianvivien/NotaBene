import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { DocNode, NoteDoc } from '@/lib/schema';
import { applyDeltaContent } from '@/lib/mcp/toolHandlers';
import { BASE, CASES } from '@/lib/mcp/fixtures/blockPatchCases';
import { sameDoc } from '@/lib/notes/editorSteps';
import { editorExtensions } from './extensions';
import { EXTERNAL_WRITE, patchTopLevelBlocks } from './externalDoc';

let editor: Editor;
afterEach(() => editor?.destroy());

const paragraph = (text: string): DocNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
});

function setup(...texts: string[]) {
  const doc: NoteDoc = { type: 'doc', content: texts.map(paragraph) };
  editor = new Editor({ extensions: [StarterKit], content: doc });
  const cache = new WeakMap<ProseMirrorNode, DocNode>();
  editor.state.doc.forEach((child, _offset, index) =>
    cache.set(child, doc.content[index]!),
  );
  return { doc, cache };
}

describe('an outside change in the open editor', () => {
  it('replaces only the blocks that changed and keeps the caret', () => {
    const { doc, cache } = setup('One', 'Two', 'Three');
    // The caret in "Three", after "Th".
    const three = editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize;
    editor.commands.setTextSelection(three + 3);
    const seen: boolean[] = [];
    editor.on('transaction', ({ transaction }) =>
      seen.push(transaction.getMeta(EXTERNAL_WRITE) === true),
    );
    const incoming: NoteDoc = {
      type: 'doc',
      content: [paragraph('Agent'), doc.content[0]!, paragraph('Deux'), doc.content[2]!],
    };
    expect(patchTopLevelBlocks(editor, incoming, cache)).toBe('applied');
    expect(editor.getText({ blockSeparator: '|' })).toBe('Agent|One|Deux|Three');
    const { $head } = editor.state.selection;
    expect($head.parent.textContent).toBe('Three');
    expect($head.parentOffset).toBe(2);
    expect(seen).toEqual([true]);
    // The store's objects stand for the editor's blocks again.
    expect(cache.get(editor.state.doc.child(1))).toBe(doc.content[0]);
    expect(cache.get(editor.state.doc.child(0))).toBe(incoming.content[0]);
  });

  it('removes blocks', () => {
    const { doc, cache } = setup('One', 'Two', 'Three');
    const incoming: NoteDoc = {
      type: 'doc',
      content: [doc.content[0]!, doc.content[2]!],
    };
    expect(patchTopLevelBlocks(editor, incoming, cache)).toBe('applied');
    expect(editor.getText({ blockSeparator: '|' })).toBe('One|Three');
  });

  it('gives the note editor the same document as loading it afresh', () => {
    const extensions = () =>
      editorExtensions('', undefined, undefined, undefined, {}, true);
    for (const edit of CASES) {
      const expected = applyDeltaContent(BASE, edit);
      if (!expected.ok) continue;
      const base: NoteDoc = { type: 'doc', content: BASE };
      const target: NoteDoc = { type: 'doc', content: expected.value };
      editor = new Editor({ extensions: extensions(), content: base });
      const cache = new WeakMap<ProseMirrorNode, DocNode>();
      editor.state.doc.forEach((child, _offset, index) => cache.set(child, BASE[index]!));
      let transactions = 0;
      let updates = 0;
      editor.on('transaction', () => transactions++);
      editor.on('update', ({ transaction }) => {
        if (!transaction.getMeta(EXTERNAL_WRITE)) updates++;
      });
      const outcome = patchTopLevelBlocks(editor, target, cache);
      const fresh = new Editor({ extensions: extensions(), content: target });
      // Only the edit that changes nothing has nothing to apply.
      expect(outcome).toBe(sameDoc(base, target) ? 'unsupported' : 'applied');
      expect(updates).toBe(0);
      if (outcome === 'applied') {
        expect(transactions).toBe(1);
        const length = expected.value.length;
        const { content = [] } = editor.getJSON();
        expect(content.slice(0, length)).toEqual(fresh.getJSON().content);
        // Anything past the document is the editor's own trailing paragraph.
        for (const extra of content.slice(length)) {
          expect(extra.type).toBe('paragraph');
          expect(extra.content).toBeUndefined();
        }
      }
      fresh.destroy();
      editor.destroy();
    }
  });
});
