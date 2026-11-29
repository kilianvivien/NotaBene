import { describe, expect, it } from 'vitest';
import type { PdfAnnotation } from '@/lib/schema';
import { mergeForeignAnnotations } from './annotationMerge';
import type { ForeignAnnotation } from './foreignAnnotations';

const T0 = '2026-12-01T09:00:00.000Z';
const T1 = '2026-12-02T09:00:00.000Z';
const T2 = '2026-12-03T09:00:00.000Z';

const rect = { x1: 70, y1: 696, x2: 290, y2: 712 };
function foreign(
  key: string,
  overrides: Partial<ForeignAnnotation> = {},
): ForeignAnnotation {
  return {
    key,
    subtype: 'Highlight',
    page: 1,
    rects: [rect],
    text: key,
    comment: '',
    color: 'yellow',
    ...overrides,
  };
}
let counter = 0;
const mint = () => `minted-${++counter}`;

function imported(key: string, overrides: Partial<PdfAnnotation> = {}): PdfAnnotation {
  return {
    id: `id-${key}`,
    page: 1,
    rects: [rect],
    text: key,
    comment: '',
    color: 'yellow',
    createdAt: T0,
    updatedAt: T0,
    origin: 'pdf',
    externalKey: key,
    importedAt: T0,
    ...overrides,
  };
}
const own: PdfAnnotation = {
  ...imported('own'),
  id: 'own',
  origin: 'notabene',
  externalKey: null,
  importedAt: null,
};

describe('merging a file’s annotations', () => {
  it('adds what is new, and a second run on the same file changes nothing', () => {
    const first = mergeForeignAnnotations(
      [own],
      [],
      [foreign('a'), foreign('b')],
      T1,
      mint,
    );
    expect(first).toMatchObject({
      added: 2,
      changed: true,
      importedAnnotationKeys: ['a', 'b'],
    });
    expect(first.annotations[0]).toBe(own);
    expect(first.annotations[1]).toMatchObject({
      origin: 'pdf',
      externalKey: 'a',
      importedAt: T1,
    });

    const again = mergeForeignAnnotations(
      first.annotations,
      first.importedAnnotationKeys,
      [foreign('a'), foreign('b')],
      T2,
      mint,
    );
    expect(again).toMatchObject({ added: 0, updated: 0, removed: 0, changed: false });
    expect(again.annotations).toEqual(first.annotations);
  });

  it('follows the file where the student has not touched it', () => {
    const merged = mergeForeignAnnotations(
      [imported('a')],
      ['a'],
      [foreign('a', { comment: 'new note' })],
      T1,
      mint,
    );
    expect(merged.updated).toBe(1);
    expect(merged.annotations[0]).toMatchObject({
      comment: 'new note',
      updatedAt: T1,
      importedAt: T1,
    });
  });

  it('leaves alone a highlight edited here, even when the file changes or drops it', () => {
    const edited = imported('a', { comment: 'mine', updatedAt: T1 });
    const changed = mergeForeignAnnotations(
      [edited],
      ['a'],
      [foreign('a', { comment: 'theirs' })],
      T2,
      mint,
    );
    expect(changed.annotations).toEqual([edited]);
    expect(changed.kept).toBe(1);
    const dropped = mergeForeignAnnotations([edited], ['a'], [], T2, mint);
    expect(dropped.annotations).toEqual([edited]);
  });

  it('does not bring back one the student deleted', () => {
    const merged = mergeForeignAnnotations([], ['a'], [foreign('a')], T1, mint);
    expect(merged).toMatchObject({ annotations: [], dismissed: 1, changed: false });
  });

  it('removes an untouched one the file no longer has, and never NotaBene’s own', () => {
    const merged = mergeForeignAnnotations([own, imported('a')], ['a'], [], T1, mint);
    expect(merged.annotations).toEqual([own]);
    expect(merged.removed).toBe(1);
    expect(merged.importedAnnotationKeys).toEqual([]);
  });

  it('takes back what the file itself had dropped, but not what was deleted here', () => {
    const keys = ['a', 'deleted'];
    const blank = mergeForeignAnnotations([imported('a')], keys, [], T1, mint);
    expect(blank).toMatchObject({ removed: 1, importedAnnotationKeys: ['deleted'] });
    const back = mergeForeignAnnotations(
      blank.annotations,
      blank.importedAnnotationKeys,
      [foreign('a'), foreign('deleted')],
      T2,
      mint,
    );
    expect(back).toMatchObject({ added: 1, dismissed: 1 });
    expect(back.annotations.map((entry) => entry.externalKey)).toEqual(['a']);
  });

  it('takes one of two identical annotations', () => {
    const merged = mergeForeignAnnotations(
      [],
      [],
      [foreign('a'), foreign('a')],
      T1,
      mint,
    );
    expect(merged.added).toBe(1);
  });
});
