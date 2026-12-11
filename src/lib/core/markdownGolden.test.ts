/**
 * The editor's own Markdown fixtures, run through the core (plan §7 item 1).
 *
 * `markdown.test.ts` and `obsidianLinks.test.ts` are the golden tests of
 * the Markdown dialect. Here they run unchanged with `markdownToDoc` and
 * `docToMarkdown` swapped for the Rust reader and writer, which the
 * importers use — so every fixture passes through both paths.
 */
import { vi } from 'vitest';
import {
  coreDocToMarkdown,
  coreMarkdownToDoc,
  type CoreMarkdownOptions,
} from '@/lib/core';
import { NoteDocSchema } from '@/lib/schema';

vi.mock('@/editor/markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/editor/markdown')>();
  return {
    ...actual,
    markdownToDoc: (markdown: string, options?: CoreMarkdownOptions) =>
      NoteDocSchema.parse(coreMarkdownToDoc(markdown, options)),
    docToMarkdown: coreDocToMarkdown,
  };
});

await import('@/editor/markdown/markdown.test');
await import('@/editor/markdown/obsidianLinks.test');
