/** The block edits `blockPatches.test.ts` records for the native port and
 * `coedit.test.ts` holds the editor's merge to. */
import { markdownToDoc } from '@/editor/markdown';
import type { applyDeltaContent } from '../toolHandlers';

export const BASE = markdownToDoc(
  '# Limits\n\nA limit describes behaviour near a point.\n\n\n\n- one\n- two\n\n> [!note] Remember\n> continuity\n\n```js\nx\n```',
).content;

type Edit = Parameters<typeof applyDeltaContent>[1];
export const CASES: Edit[] = [
  { appendMarkdown: 'Last **line**.' },
  { prependMarkdown: '## Summary\n\nShort.' },
  { prependMarkdown: '', appendMarkdown: '' },
  { patches: [{ index: 0, action: 'replace', markdown: '# Limits and continuity' }] },
  { patches: [{ index: 2, action: 'remove' }] },
  {
    patches: [
      { index: 1, action: 'insert', markdown: 'Before one.' },
      { index: 1, action: 'insert', markdown: 'Before two.' },
      { index: 1, action: 'replace', markdown: 'Replaced [[Other|n2]].' },
    ],
  },
  { patches: [{ index: BASE.length, action: 'insert', markdown: 'At the end.' }] },
  { patches: [{ index: BASE.length + 1, action: 'insert', markdown: 'x' }] },
  {
    patches: [
      { index: 3, action: 'remove' },
      { index: 3, action: 'replace', markdown: 'y' },
    ],
  },
  {
    prependMarkdown: 'Top.',
    appendMarkdown: 'Bottom.',
    patches: [
      { index: 0, action: 'insert', markdown: 'Under top.' },
      { index: BASE.length, action: 'insert', markdown: 'Above bottom.' },
      { index: 4, action: 'remove' },
    ],
  },
  {
    patches: [
      {
        index: 1,
        action: 'replace',
        markdown: '$$x^2$$\n\n| a | b |\n|---|---|\n| 1 | 2 |',
      },
    ],
  },
];
