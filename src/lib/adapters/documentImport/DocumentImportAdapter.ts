import type { ImportedDocument } from '@/lib/schema';

/** Recognised text for one page of a PDF, on its way back to the converter.
 *  `page` is 1-indexed, matching how the conversion failure names pages. */
export interface OcrPageText {
  page: number;
  text: string;
}

/** Aborting kills the conversion where it runs (the desktop build parses in a
 *  helper process, `src-tauri/src/document_import.rs`). */
export interface ExtractOptions {
  signal?: AbortSignal;
}

/** Deterministic extraction only. Note creation remains in the command layer. */
export interface DocumentImportAdapter {
  extractBytes(
    bytes: Blob,
    filename: string,
    options?: ExtractOptions,
  ): Promise<ImportedDocument>;
  /**
   * Convert a PDF whose scanned pages have since been read.
   *
   * Separate from `extractBytes` because it can only be reached after an
   * `ocr_required` failure the student answered. The converter goes page by
   * page and puts `pages` back among the ones it could read itself — which is
   * the whole point, since a single scanned page makes the normal path refuse
   * the entire document rather than return text with a hole in it.
   */
  extractPdfWithOcr(
    bytes: Blob,
    filename: string,
    pages: OcrPageText[],
    options?: ExtractOptions,
  ): Promise<ImportedDocument>;
  /**
   * The text of some pages of an attached PDF, by 1-indexed page; a page with
   * no text is absent. The review reads slide text with it, for spelling.
   * The desktop build reads the file by asset id in the document helper, so
   * neither the bytes nor a parser reach the webview; `load` is for a build
   * without one.
   */
  pdfPageTexts(
    asset: { assetId: string; load(): Promise<Blob | null> },
    pages: Iterable<number>,
    options?: ExtractOptions,
  ): Promise<Map<number, string>>;
}
