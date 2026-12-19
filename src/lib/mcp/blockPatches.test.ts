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
import { applyDeltaContent } from './toolHandlers';
import { BASE, CASES } from './fixtures/blockPatchCases';

const FIXTURE = join(process.cwd(), 'src/lib/mcp/fixtures/block-patches.json');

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
