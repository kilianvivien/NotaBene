import { expect, it } from 'vitest';
import type { DocNode, NoteDoc } from '@/lib/schema';
import { taskMentionsMoved } from './editorSteps';

const text = (value: string): DocNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text: value }],
});
const doc = (...content: DocNode[]): NoteDoc => ({ type: 'doc', content });

it('sees a task mention come, go or move, and ignores the typing around it', () => {
  const task: DocNode = {
    type: 'paragraph',
    content: [{ type: 'taskRef', attrs: { taskId: 't' } }],
  };
  const first = text('one');
  const before = doc(first, task);
  expect(taskMentionsMoved(before, doc(text('one more'), task))).toBe(false);
  expect(taskMentionsMoved(before, doc(first))).toBe(true);
  expect(taskMentionsMoved(doc(first), before)).toBe(true);
});
