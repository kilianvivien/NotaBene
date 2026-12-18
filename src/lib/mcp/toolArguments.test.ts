// Task times without an offset are the student's local time; pin the zone so
// the fixture holds both daylight-saving changes. Set before any `Date`.
process.env.TZ = 'Europe/Paris';

/**
 * The argument errors MCP clients get, as the webview's Zod schemas produce
 * them. Reads answered natively (`src-tauri/src/mcp/native/arguments.rs`)
 * must give the same error for the same call, and the Rust tests read this
 * fixture to hold them to it.
 *
 * Regenerate after a deliberate schema change with
 * `NB_GENERATE_MCP_FIXTURES=1 pnpm vitest run src/lib/mcp/toolArguments.test.ts`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { invalidArguments, TOOL_ARGUMENT_SCHEMAS } from './toolHandlers';

const FIXTURE = join(process.cwd(), 'src/lib/mcp/fixtures/tool-arguments.json');

/** Calls a native read takes; each decodes into the Rust parameter type. */
const CASES: [string, Record<string, unknown>][] = [
  ['define', { term: '  entropy ' }],
  ['define', { term: ' ', noteTitle: 'a'.repeat(301) }],
  [
    'generate_flashcards',
    { noteIds: ['a'], target: { noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z' } },
  ],
  [
    'generate_flashcards',
    { noteIds: [''], style: 'bad', count: 0, target: { noteId: '', baseUpdatedAt: 'x' } },
  ],
  ['synthesize_notes', { noteIds: ['a'], title: '  Summary  ' }],
  ['synthesize_notes', { noteIds: [], title: ' ', style: 'bad' }],
  ['visualize_note', { noteId: 'a', baseUpdatedAt: '2026-12-15T12:00:00Z' }],
  [
    'visualize_note',
    {
      noteId: '',
      baseUpdatedAt: 'x',
      kind: 'bad',
      imageOccurrence: 1001,
      placement: 'bad',
    },
  ],
  ['review_lecture', { noteId: 'a' }],
  ['review_lecture', { noteId: '', attachmentId: '', kinds: ['unknown'] }],
  ['export_notes', { noteIds: [], format: 'text', fileName: '', layout: 'bad' }],
  ['export_notes', { noteIds: ['n'], format: 'docx', fileName: 'Lecture.docx' }],
  ['merge_notes', { notes: [] }],
  ['merge_notes', { notes: [{ noteId: '', baseUpdatedAt: 'x' }], sourceFate: 'delete' }],
  [
    'merge_notes',
    {
      notes: [
        { noteId: 'a', baseUpdatedAt: '2026-12-15T12:00:00Z' },
        { noteId: 'b', baseUpdatedAt: '2026-12-15T12:00:00Z' },
      ],
    },
  ],
  ['link_mentions', { links: [] }],
  ['link_mentions', { links: [{ sourceId: '', targetId: '', baseUpdatedAt: 'x' }] }],
  [
    'link_mentions',
    { links: [{ sourceId: 'a', targetId: 'b', baseUpdatedAt: '2026-12-15T12:00:00Z' }] },
  ],
  ['list_notes', { scope: 'all', limit: 0 }],
  ['list_notes', { limit: 501 }],
  ['search_notes', { query: '', limit: 201 }],
  ['read_note', { noteId: '', format: 'html' }],
  ['list_tasks', {}],
  ['list_tasks', { status: ['todo', 'bogus', 'x'], courseId: null, parentId: null }],
  ['list_tasks', { scope: 'x', sort: 'y', limit: 0, offset: -1 }],
  ['list_tasks', { limit: 501, dueBefore: 'soon' }],
  ['list_tasks', { limit: -3 }],
  ['list_tasks', { dueBefore: '2026-10-05T10:00Z' }],
  ['list_tasks', { dueBefore: '2026-02-30T10:00:00Z' }],
  ['list_tasks', { dueBefore: '2026-10-05T10:00:00' }],
  [
    'list_tasks',
    { dueBefore: '2026-10-05T10:00:00+02:00', scope: 'all', sort: 'manual' },
  ],
  ['list_tasks', { dueBefore: '2028-02-29T10:00:00.123456Z' }],
  ['list_versions', { noteId: '', limit: 101 }],
  ['list_versions', { noteId: 'n', limit: 0 }],
  ['read_version', { noteId: '', versionId: '', format: 'json' }],
  ['read_version', { noteId: 'n', versionId: 'v', format: 'blocks' }],
  ['list_annotations', { noteId: '' }],
  ['read_attachment', { noteId: '', attachmentId: '', maxChars: 5 }],
  ['read_attachment', { noteId: 'a', attachmentId: 'b', maxChars: 60_001 }],
  ['read_attachment', { noteId: 'a', attachmentId: '' }],
  ['read_attachment', { noteId: 'a', attachmentId: 'b', offset: 12, maxChars: 1_000 }],
  ['find_mentions', {}],
  ['find_mentions', { noteIds: ['a', ''], courseId: '', limit: 501 }],
  ['find_mentions', { noteIds: Array(501).fill('') }],
  ['find_related', { noteId: '', courseId: '', noteIds: [''], limit: 101 }],
  ['find_related', { noteId: 'n', noteIds: ['a'], limit: 100 }],
  ['create_task', { title: '  Essay  ' }],
  ['create_task', { title: '   ' }],
  ['create_task', { title: 'x'.repeat(501) }],
  [
    'create_task',
    { title: 'a', details: 'x'.repeat(10_001), status: 'no', priority: 'urgent' },
  ],
  ['create_task', { title: 'a', dueAt: '2026-10-05', remindAt: '2026-10-04T18:00' }],
  ['create_task', { title: 'a', dueAt: '2026-10-05T14:00:30.5' }],
  ['create_task', { title: 'a', dueAt: '2026-03-29T02:30' }],
  ['create_task', { title: 'a', dueAt: '2026-10-25T02:30' }],
  ['create_task', { title: 'a', dueAt: '2026-02-30' }],
  ['create_task', { title: 'a', dueAt: '2026-10-05T25:00' }],
  ['create_task', { title: 'a', dueAt: '2026-10-05T10:75' }],
  ['create_task', { title: 'a', dueAt: '2026-10-05T10:00:00+02:00' }],
  ['create_task', { title: 'a', dueAt: 'next friday' }],
  [
    'create_task',
    {
      title: 'a',
      dueAt: null,
      remindAt: null,
      courseId: null,
      parentId: null,
      recurrence: null,
    },
  ],
  ['create_task', { title: 'a', recurrence: { freq: 'weekly' }, noteIds: [''] }],
  [
    'create_task',
    { title: 'a', recurrence: { freq: 'yearly', interval: 0, weekdays: [7, -1] } },
  ],
  ['create_task', { title: 'a', noteIds: Array(101).fill('n') }],
  ['update_task', { taskId: '', baseUpdatedAt: 'yesterday', title: '' }],
  ['update_task', { taskId: 't', details: 'x', appendDetails: 'y' }],
  ['update_task', { taskId: '', details: 'x', prependDetails: 'y' }],
  ['update_task', { taskId: 't', status: 'bad', details: 'x', appendDetails: 'y' }],
  ['update_task', { taskId: 't', dueAt: '2026-02-30', details: 'x', appendDetails: 'y' }],
  ['update_task', { taskId: 't', dueAt: 'soon', details: 'x', appendDetails: 'y' }],
  ['update_task', { taskId: 't', baseUpdatedAt: 'x', details: 'x', appendDetails: 'y' }],
  [
    'update_task',
    {
      taskId: 't',
      recurrence: { freq: 'weekly', interval: 0 },
      details: 'x',
      appendDetails: 'y',
    },
  ],
  [
    'update_task',
    { taskId: 't', recurrence: { freq: 'hourly' }, details: 'x', appendDetails: 'y' },
  ],
  ['update_task', { taskId: 't', trashed: true }],
  [
    'update_task',
    { taskId: 't', dueAt: '2026-10-05', recurrence: { freq: 'monthly', interval: 53 } },
  ],
  [
    'update_task',
    {
      taskId: 't',
      baseUpdatedAt: '2026-12-15T12:00:00.000Z',
      prependDetails: 'a',
      appendDetails: 'b',
      courseId: null,
    },
  ],
  ['complete_task', { taskId: '' }],
  ['complete_task', { taskId: 't' }],
  ['complete_task', { taskId: 't', done: false, baseUpdatedAt: 'x' }],
  ['link_task_note', { taskId: '', noteId: '' }],
  ['link_task_note', { taskId: 't', noteId: 'n' }],
  ['trash_notes', { notes: [] }],
  ['trash_notes', { notes: [{ noteId: '', baseUpdatedAt: 'x' }] }],
  ['trash_notes', { notes: [{ noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z' }] }],
  [
    'trash_notes',
    { notes: Array.from({ length: 501 }, () => ({ noteId: '', baseUpdatedAt: 'x' })) },
  ],
  ['restore_notes', { notes: [{ noteId: 'n', baseUpdatedAt: '2026-12-15' }] }],
  ['archive_notes', { notes: [] }],
  ['archive_notes', { notes: [{ noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z' }] }],
  [
    'archive_notes',
    {
      notes: [{ noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z' }],
      archived: false,
    },
  ],
  ['manage_tags', {}],
  ['manage_tags', { noteId: 'n', add: ['exam'] }],
  [
    'manage_tags',
    { noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z', add: ['topic:limits'] },
  ],
  ['manage_tags', { notes: [], add: ['x'] }],
  [
    'manage_tags',
    {
      notes: [{ noteId: '', baseUpdatedAt: 'x' }],
      remove: ['t'],
    },
  ],
  [
    'manage_tags',
    { rename: [{ tagId: 't', name: ' topic:Thermo ', namespace: 'topic' }] },
  ],
  ['manage_tags', { rename: [{ tagId: 't', name: 'topic:', namespace: 'topic' }] }],
  ['manage_tags', { rename: [{ tagId: 't', name: 'null:x', namespace: null }] }],
  ['manage_tags', { rename: [{ tagId: '', name: '  ', namespace: 'bogus' }] }],
  ['manage_tags', { rename: [{ tagId: 't', name: 'x'.repeat(101), namespace: 3 }] }],
  [
    'manage_tags',
    { add: ['x'], rename: [{ tagId: 't', name: 'x'.repeat(101), namespace: null }] },
  ],
  [
    'manage_tags',
    { add: ['x'], rename: [{ tagId: 't', name: 'n', namespace: 'bogus' }] },
  ],
  ['manage_tags', { add: ['x'], rename: [{ tagId: '', name: 'n', namespace: null }] }],
  ['update_note', { noteId: '', baseUpdatedAt: 'x' }],
  ['update_note', { noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z' }],
  [
    'update_note',
    { noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00+01:00', appendMarkdown: 'x' },
  ],
  [
    'update_note',
    {
      noteId: 'n',
      baseUpdatedAt: '2026-12-15T12:00:00Z',
      markdown: '# A',
      appendMarkdown: 'b',
      title: 't'.repeat(501),
    },
  ],
  [
    'update_note',
    {
      noteId: 'n',
      baseUpdatedAt: '2026-12-15T12:00:00Z',
      markdown: '# A',
      doc: { type: 'doc', content: [{ type: 'paragraph' }] },
    },
  ],
  ['update_note', { noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z', patches: [] }],
  [
    'update_note',
    {
      noteId: 'n',
      baseUpdatedAt: '2026-12-15T12:00:00Z',
      patches: [
        { index: 0, action: 'replace', markdown: '  ' },
        { index: 1, action: 'insert' },
        { index: 2, action: 'remove' },
      ],
    },
  ],
  [
    'update_note',
    {
      noteId: 'n',
      baseUpdatedAt: '2026-12-15T12:00:00Z',
      patches: [{ index: 0, action: 'move' }],
      markdown: 'x',
    },
  ],
  [
    'update_note',
    {
      noteId: 'n',
      baseUpdatedAt: '2026-12-15T12:00:00Z',
      patches: [{ index: 3, action: 'insert', markdown: 'New.' }],
      courseId: null,
      sectionId: 's',
      archived: false,
    },
  ],
  [
    'update_note',
    {
      noteId: 'n',
      baseUpdatedAt: '2026-12-15T12:00:00Z',
      doc: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }],
      },
    },
  ],
  ['create_note', {}],
  [
    'create_note',
    { title: 't'.repeat(501), markdown: 'a', doc: { type: 'doc', content: [] } },
  ],
  ['create_note', { appendMarkdown: 'x', tags: ['topic:a'] }],
  [
    'create_note',
    { copyFrom: { noteId: '', baseUpdatedAt: 'x' }, markdown: 'a', prependMarkdown: 'p' },
  ],
  [
    'create_note',
    {
      title: 'Copy',
      courseId: 'c',
      copyFrom: { noteId: 'n', baseUpdatedAt: '2026-12-15T12:00:00Z' },
      prependMarkdown: '## Summary',
    },
  ],
  ['create_note', { title: 'Plain', markdown: '# Hello', sectionId: 's', tags: [] }],
  ['create_course', { name: '' }],
  ['create_course', { name: 'Calculus', professor: 'p'.repeat(201), semester: '' }],
  ['create_course', { name: ' Calculus ', semester: 'Fall' }],
  ['organize', {}],
  ['organize', { createSection: { courseId: '', name: '  ' } }],
  ['organize', { createSection: { courseId: 'c', name: ' Week 1 ' } }],
  [
    'organize',
    {
      moves: [
        { noteId: '', baseUpdatedAt: 'x', courseId: 4, sectionId: null },
        {
          noteId: 'n',
          baseUpdatedAt: '2026-12-15T12:00:00Z',
          courseId: null,
          sectionId: [],
        },
      ],
    },
  ],
  [
    'organize',
    {
      moves: [{ noteId: '', baseUpdatedAt: 'x', courseId: 'c', sectionId: 'new' }],
    },
  ],
  [
    'organize',
    {
      createSection: { courseId: 'c', name: 'Week 2' },
      moves: [
        {
          noteId: 'n',
          baseUpdatedAt: '2026-12-15T12:00:00Z',
          courseId: 'c',
          sectionId: 'new',
        },
      ],
    },
  ],
];

it('records the errors Zod gives for native reads', () => {
  const cases = CASES.map(([tool, args]) => {
    const schema = TOOL_ARGUMENT_SCHEMAS[tool as keyof typeof TOOL_ARGUMENT_SCHEMAS];
    if (!schema) throw new Error(`no schema for ${tool}`);
    const parsed = schema.safeParse(args);
    // What the handler goes on with: defaults filled, times converted.
    if (parsed.success) return { tool, args, error: null, value: parsed.data };
    const failed = invalidArguments(parsed.error.issues);
    if (failed.ok) throw new Error('unreachable');
    return {
      tool,
      args,
      error: {
        code: failed.code,
        message: failed.message,
        recoverable: true,
        details: failed.details,
      },
    };
  });
  if (process.env.NB_GENERATE_MCP_FIXTURES) {
    writeFileSync(FIXTURE, `${JSON.stringify(cases, null, 1)}\n`);
  }
  expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(cases);
});
