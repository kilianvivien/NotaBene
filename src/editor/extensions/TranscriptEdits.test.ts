import { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorExtensions } from './index';

const said = (text: string, offsetMs: number) => ({
  type: 'paragraph',
  attrs: { audioAnchor: { recordingId: 'r', offsetMs } },
  content: [{ type: 'text', text }],
});

let editor: Editor;
afterEach(() => editor.destroy());

function open() {
  const onEdited = vi.fn();
  const element = document.createElement('div');
  document.body.append(element);
  editor = new Editor({
    element,
    extensions: editorExtensions('', undefined, undefined, undefined, {}, false, {
      onEdited,
    }),
    content: {
      type: 'doc',
      content: [
        said('les thyloïdes', 0),
        said('le cycle', 4000),
        { type: 'paragraph', content: [{ type: 'text', text: 'mine' }] },
      ],
    },
  });
  return onEdited;
}
const calls = (spy: ReturnType<typeof vi.fn>) =>
  spy.mock.calls.map(([{ before, after }]) => [before, after]);

describe('TranscriptEdits', () => {
  it('reports a paragraph once the caret leaves it, not while it is typed in', () => {
    const onEdited = open();
    editor.commands.setTextSelection(14);
    editor.view.dispatch(editor.state.tr.insertText('x', 14));
    editor.view.dispatch(editor.state.tr.insertText('y', 15));
    expect(onEdited).not.toHaveBeenCalled();
    editor.commands.setTextSelection(20);
    expect(calls(onEdited)).toEqual([['les thyloïdes', 'les thyloïdesxy']]);
    // Passing through again changes nothing.
    editor.commands.setTextSelection(3);
    editor.commands.setTextSelection(20);
    expect(onEdited).toHaveBeenCalledTimes(1);
  });

  it('keeps the old words when selecting and typing arrive together', () => {
    const onEdited = open();
    const { tr } = editor.state;
    editor.view.dispatch(
      tr.setSelection(TextSelection.create(tr.doc, 5, 14)).insertText('thylakoïdes'),
    );
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    expect(calls(onEdited)).toEqual([['les thyloïdes', 'les thylakoïdes']]);
  });

  it('reports on blur, once', () => {
    const onEdited = open();
    editor.commands.setTextSelection(14);
    editor.view.dispatch(editor.state.tr.insertText('x', 14));
    editor.view.dom.dispatchEvent(new FocusEvent('blur'));
    editor.commands.setTextSelection(20);
    expect(onEdited).toHaveBeenCalledTimes(1);
  });

  it('never takes an agent’s words, or an unanchored paragraph, for a correction', () => {
    const onEdited = open();
    editor.commands.setTextSelection(14);
    editor.view.dispatch(
      editor.state.tr.insertText('agent ', 1).setMeta('addToHistory', false),
    );
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.insertContent('!');
    editor.commands.setTextSelection(3);
    expect(onEdited).not.toHaveBeenCalled();
  });
});
