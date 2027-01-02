import { beforeAll, expect, it } from 'vitest';
import i18n from '@/lib/i18n';
import { TOOL_ARGUMENT_SCHEMAS } from '@/lib/mcp/toolHandlers';
import type { Course, Section, Tag } from '@/lib/schema';
import type { AcpCard } from '@/lib/schema/acp';
import { changeInWords } from './acpChange';

const names = {
  courses: [{ id: 'c-1', name: 'Physics' } as Course],
  sections: { 'c-1': [{ id: 's-1', courseId: 'c-1', name: 'Week 1' } as Section] },
  tags: [{ id: 't-1', namespace: null, name: 'todo' } as Tag],
};
const entropy = { id: 'n-1', title: 'Entropy' };
const heat = { id: 'n-2', title: 'Heat' };
const at = '2026-12-01T10:00:00.000Z';

function words(tool: string, args: object, change: Partial<AcpCard['change']> = {}) {
  const card: AcpCard = {
    id: 'card',
    tool,
    always: false,
    change: { notes: [], task: null, courses: [], hunks: [], arguments: args, ...change },
  };
  return changeInWords(card, names, i18n.t, 'en');
}

beforeAll(() => i18n.changeLanguage('en'));

it('names the notes, the place and the tags, and no id', () => {
  expect(
    words(
      'update_note',
      {
        noteId: 'n-1',
        baseUpdatedAt: at,
        title: 'Heat',
        courseId: 'c-1',
        sectionId: 's-1',
      },
      { notes: [entropy] },
    ),
  ).toEqual({
    title: 'Edit “Entropy”',
    lines: ['New title: Heat', 'In: Physics / Week 1'],
    complete: true,
  });
  expect(
    words(
      'manage_tags',
      { notes: [], add: ['exam'], remove: ['t-1'] },
      { notes: [entropy, heat] },
    ),
  ).toMatchObject({
    title: 'Change the tags of 2 notes',
    lines: ['Adds: Exam', 'Removes: Todo'],
    complete: true,
  });
  expect(
    words(
      'organize',
      {
        createSection: { courseId: 'c-1', name: 'Week 2' },
        moves: [
          { noteId: 'n-1', baseUpdatedAt: at, courseId: 'c-1', sectionId: 'new' },
          { noteId: 'n-2', baseUpdatedAt: at, courseId: null, sectionId: null },
        ],
      },
      { notes: [entropy, heat] },
    ),
  ).toMatchObject({ title: 'File 2 notes', complete: true });
  expect(
    words(
      'link_mentions',
      { links: [{ sourceId: 'n-1', targetId: 'n-2', baseUpdatedAt: at }] },
      { notes: [entropy, heat] },
    ),
  ).toMatchObject({ lines: ['Entropy → Heat'], complete: true });
});

it('says the year of a deadline', () => {
  const { lines, complete } = words('create_task', {
    title: 'Essay',
    dueAt: '2031-03-04',
    priority: 'high',
  });
  expect(lines).toEqual(['Due: Tue, Mar 4, 2031', 'Priority: High']);
  expect(complete).toBe(true);
});

it('leaves what it has no words for to the call itself', () => {
  const note = { notes: [entropy] };
  expect(words('update_note', { noteId: 'n-1', colour: 'red' }, note).complete).toBe(
    false,
  );
  expect(words('update_note', { noteId: 'n-1', courseId: 'gone' }, note).complete).toBe(
    false,
  );
  // Text the card has no before and after for.
  expect(words('update_note', { noteId: 'n-1', markdown: '' }, note).complete).toBe(
    false,
  );
  expect(
    words('create_task', { title: 'A', recurrence: { freq: 'weekly', interval: 2 } })
      .complete,
  ).toBe(false);
  expect(words('create_task', { title: 'A', parentId: 'task' }).complete).toBe(false);
  expect(words('something_new', {})).toMatchObject({
    title: 'something_new',
    complete: false,
  });
});

it('has a sentence in both languages for every tool that changes something', async () => {
  const changes = [
    'update_note',
    'create_note',
    'merge_notes',
    'trash_notes',
    'restore_notes',
    'archive_notes',
    'link_mentions',
    'manage_tags',
    'create_course',
    'organize',
    'create_task',
    'update_task',
    'complete_task',
    'link_task_note',
    'export_notes',
  ];
  for (const language of ['en', 'fr']) {
    await i18n.changeLanguage(language);
    for (const tool of changes) {
      expect(TOOL_ARGUMENT_SCHEMAS).toHaveProperty(tool);
      for (const notes of [[], [entropy], [entropy, heat]])
        expect(words(tool, {}, { notes }).title).not.toMatch(/ownAgent|_/);
    }
  }
  await i18n.changeLanguage('en');
});

it('opens the call itself for a document, which can change what text does not show', () => {
  const hunks = [{ at: 0, before: ['One'], after: ['Two'] }];
  const doc = { type: 'doc', content: [] };
  const base = { noteId: 'n-1', baseUpdatedAt: at };
  const shown = { notes: [entropy], hunks };
  expect(words('update_note', { ...base, markdown: 'Two' }, shown).complete).toBe(true);
  expect(words('update_note', { ...base, doc }, shown).complete).toBe(false);
});
