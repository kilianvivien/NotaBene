/**
 * What an exported HTML file must never carry, whatever the note held.
 *
 * The `svg` of a drawing or mind map can arrive from a `notabene-drawing`
 * fence in any imported Markdown, a model's answer or an MCP write, and a
 * link can arrive as `javascript:`. The export is a file the student opens in
 * a browser with every exported note inside it.
 */
import { describe, expect, it } from 'vitest';
import { markdownToDoc } from '@/editor/markdown';
import { coreExportFiles } from '@/lib/core';
import { createNote, type NoteDoc } from '@/lib/schema';

function renderHtml(doc: NoteDoc): string {
  const {
    files: [file],
  } = coreExportFiles(
    {
      options: { format: 'html', layout: 'combined' },
      notes: [createNote({ title: 'Notes', doc })],
      courses: [],
      tags: [],
    },
    {},
  );
  if (!file || !('bytes' in file)) throw new Error('No HTML export was rendered');
  return new TextDecoder().decode(file.bytes);
}

const HOSTILE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>';

describe('HTML export of untrusted content', () => {
  it('draws a smuggled SVG as an inert image', () => {
    const doc = markdownToDoc(
      [
        '```notabene-drawing',
        JSON.stringify({ svg: HOSTILE_SVG, title: 'x' }),
        '```',
      ].join('\n'),
    );
    const html = renderHtml(doc);
    expect(html).not.toMatch(/<svg|<script|onload=/i);
    expect(html).toContain('<img src="data:image/svg+xml;charset=utf-8,');
  });

  it('keeps the words of a javascript: link and drops the target', () => {
    const html = renderHtml(
      markdownToDoc('[click me](javascript:fetch(document.body.innerHTML))'),
    );
    expect(html).toContain('click me');
    expect(html).not.toMatch(/href=|javascript:/i);
  });

  it('keeps ordinary, mail, anchor and PDF-citation links', () => {
    const html = renderHtml(
      markdownToDoc(
        '[a](https://example.org) [b](mailto:x@y.z) [c](notabene-pdf:att?page=2)',
      ),
    );
    expect(html).toContain('href="https://example.org"');
    expect(html).toContain('href="mailto:x@y.z"');
    expect(html).toContain('href="notabene-pdf:att?page=2"');
  });

  it('forbids script in the exported page itself', () => {
    const page = renderHtml(markdownToDoc('x'));
    expect(page).toContain(
      `<meta http-equiv="Content-Security-Policy" content="script-src 'none';`,
    );
  });
});
