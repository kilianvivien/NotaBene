/**
 * The document contract, checked on both sides (plan §7 item 0).
 *
 * Zod stays authoritative. The Rust model in `src-tauri/core/src/doc.rs` must
 * accept exactly what `NoteDocSchema` and `DocNodeSchema` accept, produce what
 * they produce, and refuse what they refuse, at a path Zod also names. Any
 * difference fails here.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { DocNodeSchema, NoteDocSchema } from '@/lib/schema';
import { coreParseDocNode, coreParseNoteDoc } from '@/lib/core';
import {
  MALFORMED_DOCUMENTS,
  realDocuments,
  SHAPED_DOCUMENTS,
} from './fixtures/documents';

function bothWays(value: unknown, which: 'doc' | 'node') {
  const json = JSON.stringify(value);
  const zod = (which === 'doc' ? NoteDocSchema : DocNodeSchema).safeParse(
    JSON.parse(json),
  );
  const core = which === 'doc' ? coreParseNoteDoc(json) : coreParseDocNode(json);
  return { json, zod, core };
}

function expectAgreement(value: unknown, which: 'doc' | 'node'): boolean {
  const { json, zod, core } = bothWays(value, which);
  expect(core.ok, `${which} ${json.slice(0, 200)}`).toBe(zod.success);
  if (zod.success && core.ok) {
    expect(core.value).toEqual(zod.data);
  } else if (!zod.success && !core.ok) {
    // Zod reports every issue, Rust the first it meets; that one must be
    // among Zod's.
    const paths = zod.error.issues.map((issue) => issue.path.map(String).join('.'));
    expect(
      paths,
      `${json}: core said ${core.path.join('.')} — ${core.message}`,
    ).toContain(core.path.join('.'));
  }
  return zod.success;
}

describe('the document contract, Zod against Rust', () => {
  it('agrees on every real document', () => {
    const documents = realDocuments();
    expect(documents.length).toBeGreaterThan(10);
    for (const doc of documents) expect(expectAgreement(doc, 'doc')).toBe(true);
  });

  it('agrees on the shapes the core reads', () => {
    for (const doc of SHAPED_DOCUMENTS) expect(expectAgreement(doc, 'doc')).toBe(true);
  });

  it('agrees on every node of every document, alone', () => {
    const all = [...realDocuments(), ...SHAPED_DOCUMENTS] as { content?: unknown[] }[];
    let checked = 0;
    for (const doc of all) {
      for (const node of doc.content ?? []) {
        expectAgreement(node, 'node');
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('refuses what Zod refuses', () => {
    for (const value of MALFORMED_DOCUMENTS) {
      expect(expectAgreement(value, 'doc')).toBe(false);
      expectAgreement(value, 'node');
    }
  });

  it('bounds nesting before parsing, where Zod has no bound', () => {
    // The one deliberate difference: past `LIBRARY_BOUNDS.depth`, which every
    // boundary checks with `overBounds` before Zod sees the value, Rust
    // refuses rather than recurse. Two hundred nodes deep is accepted above.
    let node: Record<string, unknown> = { type: 'text', text: 'x' };
    for (let i = 0; i < 300; i += 1) node = { type: 'listItem', content: [node] };
    const result = coreParseNoteDoc(JSON.stringify({ type: 'doc', content: [node] }));
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.message).toMatch(/nested more than 500 deep/);
  });
});

it('keeps test-only generated Rust declarations assignable both ways', () => {
  type Wire = import('./fixtures/docTypes.generated').WireDoc;
  type Node = import('./fixtures/docTypes.generated').DocNode;
  type Parsed = import('@/lib/schema').NoteDoc;
  type ParsedNode = import('@/lib/schema').DocNode;
  expectTypeOf<Wire>().toExtend<Parsed>();
  expectTypeOf<Parsed>().toExtend<Wire>();
  expectTypeOf<Node>().toExtend<ParsedNode>();
  expectTypeOf<ParsedNode>().toExtend<Node>();
});
