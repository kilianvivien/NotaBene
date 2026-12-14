import { mergeAnnotationsJson } from '@/lib/core';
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

export function mergeForeignAnnotations(
  current: PdfAnnotation[],
  importedKeys: string[],
  foreign: ForeignAnnotation[],
  now: string,
  mint: () => string,
): AnnotationMerge {
  const result: AnnotationMerge = JSON.parse(
    mergeAnnotationsJson(JSON.stringify([current, importedKeys, foreign]), now, mint),
  );
  // Preserve references for the reader's existing highlights across the WASM boundary.
  const prior = new Map(current.map((item) => [item.id, item]));
  result.annotations = result.annotations.map((item) => {
    const old = prior.get(item.id);
    return old && old.origin !== 'pdf' ? old : item;
  });
  return result;
}
