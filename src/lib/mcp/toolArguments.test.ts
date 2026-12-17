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
];

it('records the errors Zod gives for native reads', () => {
  const cases = CASES.map(([tool, args]) => {
    const schema = TOOL_ARGUMENT_SCHEMAS[tool as keyof typeof TOOL_ARGUMENT_SCHEMAS];
    if (!schema) throw new Error(`no schema for ${tool}`);
    const parsed = schema.safeParse(args);
    if (parsed.success) return { tool, args, error: null };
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
