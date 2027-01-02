/**
 * Notices when the student has finished changing a transcript paragraph.
 *
 * "Finished" is the caret leaving the paragraph, or the editor losing focus:
 * any earlier and a half-typed word would be read as a correction. A keystroke
 * costs one look at the caret's own block; the comparison runs on leaving, and
 * only if the text changed. It reads and never writes.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';

export interface TranscriptEditsOptions {
  /** One paragraph, as it was and as the student left it. */
  onEdited?(edit: { doc: ProseMirrorNode; before: string; after: string }): void;
}

/** How many times someone other than the student wrote in this editor. */
const key = new PluginKey<number>('transcriptEdits');

const anchorKey = (node: ProseMirrorNode): string | null => {
  const anchor = node.attrs.audioAnchor as {
    recordingId?: string;
    offsetMs?: number;
  } | null;
  return node.type.name === 'paragraph' && anchor?.recordingId
    ? `${anchor.recordingId}:${anchor.offsetMs}`
    : null;
};

const textOf = (node: ProseMirrorNode) =>
  node.textBetween(0, node.content.size, ' ', ' ');

function paragraphOf(doc: ProseMirrorNode, id: string): ProseMirrorNode | null {
  for (let at = 0; at < doc.childCount; at += 1) {
    if (anchorKey(doc.child(at)) === id) return doc.child(at);
  }
  return null;
}

function paragraphAt(state: EditorState): { id: string; node: ProseMirrorNode } | null {
  const { $head } = state.selection;
  if ($head.depth !== 1) return null;
  const id = anchorKey($head.parent);
  return id ? { id, node: $head.parent } : null;
}

export const TranscriptEdits = Extension.create<TranscriptEditsOptions>({
  name: 'transcriptEdits',

  addProseMirrorPlugins() {
    const { options } = this;
    let open: { id: string; text: string } | null = null;

    const settle = (state: EditorState) => {
      if (!open) return;
      const { id, text: before } = open;
      const found = paragraphOf(state.doc, id);
      if (!found) return;
      const after = textOf(found);
      open = { id, text: after };
      if (after !== before) options.onEdited?.({ doc: state.doc, before, after });
    };

    return [
      new Plugin<number>({
        key,
        state: {
          init: () => 0,
          apply: (tr, writes) =>
            tr.docChanged && tr.getMeta('addToHistory') === false ? writes + 1 : writes,
        },
        view: () => ({
          update(view: EditorView, previous: EditorState) {
            const now = paragraphAt(view.state);
            const outside = key.getState(view.state) !== key.getState(previous);
            if (outside) {
              // An agent's words are not the student's corrections.
              open = now && { id: now.id, text: textOf(now.node) };
              return;
            }
            if (open?.id === now?.id) return;
            settle(view.state);
            // A word selected and typed over at once arrives as one update, so
            // what the paragraph said is what it said before that update.
            const was =
              now && !previous.doc.eq(view.state.doc)
                ? paragraphOf(previous.doc, now.id)
                : null;
            open = now && { id: now.id, text: textOf(was ?? now.node) };
          },
        }),
        props: {
          handleDOMEvents: {
            blur(view) {
              settle(view.state);
              return false;
            },
          },
        },
      }),
    ];
  },
});
