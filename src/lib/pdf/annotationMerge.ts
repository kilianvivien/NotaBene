/**
 * What a PDF's own annotations do to the highlights NotaBene already holds
 * for it (plan §5 item 2). Pure; `importPdfAnnotationsCommand` writes the
 * result.
 *
 * The rules, which are what make a re-import of the same file a no-op:
 *
 * - **New in the file** — added, as `origin: 'pdf'`.
 * - **Changed in the file, untouched here** — follows the file.
 * - **Edited here** (`updatedAt` after `importedAt`) — the student's now. The
 *   file no longer changes or removes it.
 * - **Deleted here** — its key stays in `importedAnnotationKeys`, so the file
 *   does not bring it back.
 * - **Gone from the file, untouched here** — removed with it, and its key with
 *   it: only a deletion made *here* is remembered. Otherwise one read of the
 *   wrong copy would keep every highlight out for good.
 *
 * NotaBene's own highlights are never touched.
 */
import type { PdfAnnotation } from '@/lib/schema';
import type { ForeignAnnotation } from './foreignAnnotations';

export interface AnnotationMerge {
  annotations: PdfAnnotation[];
  importedAnnotationKeys: string[];
  added: number;
  updated: number;
  removed: number;
  /** Edited here, so the file's version was not applied. */
  kept: number;
  /** Deleted here, so not brought back. */
  dismissed: number;
  changed: boolean;
}

export function editedHere(annotation: PdfAnnotation): boolean {
  return annotation.importedAt !== null && annotation.updatedAt > annotation.importedAt;
}

const sameRects = (a: PdfAnnotation['rects'], b: PdfAnnotation['rects']) =>
  a.length === b.length &&
  a.every(
    (rect, index) =>
      rect.x1 === b[index]!.x1 &&
      rect.y1 === b[index]!.y1 &&
      rect.x2 === b[index]!.x2 &&
      rect.y2 === b[index]!.y2,
  );

export function mergeForeignAnnotations(
  current: PdfAnnotation[],
  importedKeys: string[],
  foreign: ForeignAnnotation[],
  now: string,
  mint: () => string,
): AnnotationMerge {
  const incoming = new Map<string, ForeignAnnotation>();
  for (const entry of foreign)
    if (!incoming.has(entry.key)) incoming.set(entry.key, entry);
  const known = new Set(importedKeys);
  const held = new Set(
    current.flatMap((annotation) =>
      annotation.externalKey ? [annotation.externalKey] : [],
    ),
  );

  let added = 0;
  let updated = 0;
  let removed = 0;
  let kept = 0;
  let dismissed = 0;
  const annotations: PdfAnnotation[] = [];

  for (const annotation of current) {
    if (annotation.origin !== 'pdf' || !annotation.externalKey) {
      annotations.push(annotation);
      continue;
    }
    const source = incoming.get(annotation.externalKey);
    if (editedHere(annotation)) {
      if (
        !source ||
        source.text !== annotation.text ||
        source.comment !== annotation.comment
      ) {
        kept += 1;
      }
      annotations.push(annotation);
      continue;
    }
    if (!source) {
      removed += 1;
      known.delete(annotation.externalKey);
      continue;
    }
    const same =
      source.page === annotation.page &&
      source.text === annotation.text &&
      source.comment === annotation.comment &&
      source.color === annotation.color &&
      sameRects(source.rects, annotation.rects);
    if (same) {
      annotations.push(annotation);
      continue;
    }
    updated += 1;
    annotations.push({
      ...annotation,
      page: source.page,
      rects: source.rects,
      text: source.text,
      comment: source.comment,
      color: source.color,
      updatedAt: now,
      importedAt: now,
    });
  }

  for (const [key, source] of incoming) {
    if (held.has(key)) continue;
    if (known.has(key)) {
      dismissed += 1;
      continue;
    }
    added += 1;
    annotations.push({
      id: mint(),
      page: source.page,
      rects: source.rects,
      text: source.text,
      comment: source.comment,
      color: source.color,
      createdAt: now,
      updatedAt: now,
      origin: 'pdf',
      externalKey: key,
      importedAt: now,
    });
  }

  const keys = [...known];
  for (const key of incoming.keys()) if (!known.has(key)) keys.push(key);
  return {
    annotations,
    importedAnnotationKeys: keys,
    added,
    updated,
    removed,
    kept,
    dismissed,
    changed: added + updated + removed > 0 || keys.length !== importedKeys.length,
  };
}
