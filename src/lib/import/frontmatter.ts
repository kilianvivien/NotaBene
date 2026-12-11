/**
 * The YAML block at the top of a Markdown note, read as far as notes need.
 *
 * Deliberately a small subset rather than a YAML dependency: `key: scalar`,
 * `key: [a, b]` and a block sequence of scalars cover what Obsidian, Notion and
 * NotaBene's own Markdown export write. Anything else — a nested map, a
 * multi-line string, an anchor — is not guessed at: the key is left out and
 * named in `unsupported`, so the preview can say what was lost.
 *
 * The reader is `notabene_core::sources::frontmatter` (plan §7 item 2), the
 * one the importers use natively and through WASM.
 */
import { coreParseFrontmatter, type CoreFrontmatterValue } from '@/lib/core';

export type FrontmatterValue = CoreFrontmatterValue;

export interface Frontmatter {
  data: Record<string, FrontmatterValue>;
  /** The note with the block removed. */
  body: string;
  /** Keys that were present and could not be read. */
  unsupported: string[];
}

export function parseFrontmatter(markdown: string): Frontmatter {
  return coreParseFrontmatter(markdown);
}
