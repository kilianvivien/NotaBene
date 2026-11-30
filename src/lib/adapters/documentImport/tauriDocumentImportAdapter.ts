import { invoke } from '@tauri-apps/api/core';
import { nanoid } from 'nanoid';
import { encodeBlobBase64 } from '@/lib/archive/base64';
import { ImportedDocumentSchema, type ImportedDocument } from '@/lib/schema';
import type { DocumentImportAdapter, ExtractOptions } from './DocumentImportAdapter';

function parse(value: unknown): ImportedDocument {
  return ImportedDocumentSchema.parse(value);
}

/**
 * Run one conversion under an id the Rust side can kill it by.
 *
 * The parser runs in a helper process. Aborting the signal kills that process
 * rather than letting a large document parse on for a dialog that has closed;
 * the invoke then rejects with `cancelled:`.
 */
async function convert(
  command: string,
  encode: () => Promise<Record<string, unknown>>,
  { signal }: ExtractOptions = {},
): Promise<ImportedDocument> {
  if (signal?.aborted) throw new Error('cancelled:the import was cancelled');
  const args = await encode();
  // Encoding a large document takes a moment, and nothing was listening.
  if (signal?.aborted) throw new Error('cancelled:the import was cancelled');
  const jobId = `import-${nanoid(12)}`;
  const cancel = () =>
    void invoke('document_import_cancel', { jobId }).catch(() => undefined);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return parse(await invoke(command, { ...args, jobId }));
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export const tauriDocumentImportAdapter: DocumentImportAdapter = {
  async extractBytes(bytes, filename, options) {
    return convert(
      'document_import_bytes',
      async () => ({ data: await encodeBlobBase64(bytes), filename }),
      options,
    );
  },
  async extractPdfWithOcr(bytes, filename, pages, options) {
    return convert(
      'document_import_pdf_ocr',
      async () => ({ data: await encodeBlobBase64(bytes), filename, pages }),
      options,
    );
  },
};
