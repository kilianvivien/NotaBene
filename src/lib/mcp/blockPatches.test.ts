/**
 * `update_note`'s block edits as the handler applies them. The native copy
 * (`notabene_core::note::blocks`) reads this fixture and must give the same
 * blocks or the same refusal for every case.
 *
 * Regenerate with
 * `NB_GENERATE_MCP_FIXTURES=1 pnpm vitest run src/lib/mcp/blockPatches.test.ts`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import { applyDeltaContent } from './toolHandlers';

const FIXTURE = join(process.cwd(), 'src/lib/mcp/fixtures/block-patches.json');

const BASE = markdownToDoc(
  '# Limits\n\nA limit describes behaviour near a point.\n\n\n\n- one\n- two\n\n> [!note] Remember\n> continuity\n\n```js\nx\n```',
).content;

type Edit = Parameters<typeof applyDeltaContent>[1];
const CASES: Edit[] = [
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

it('records how the handler applies block edits', () => {
  const cases = CASES.map((edit) => {
    const result = applyDeltaContent(BASE, edit);
    return result.ok
      ? {
          base: BASE,
          edit,
          content: JSON.parse(JSON.stringify(result.value)),
          error: null,
        }
      : { base: BASE, edit, content: null, error: result.message };
  });
  if (process.env.NB_GENERATE_MCP_FIXTURES) {
    writeFileSync(FIXTURE, `${JSON.stringify(cases, null, 1)}\n`);
  }
  expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(cases);
});
