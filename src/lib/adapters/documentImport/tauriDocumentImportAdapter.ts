import type { Ipc } from '../ipc.generated';
import { invoke } from '../ipc';
import { nanoid } from 'nanoid';
import { encodeBlobBase64 } from '@/lib/archive/base64';
import {
  ImportedDocumentSchema,
  PdfPageTextsSchema,
  type ImportedDocument,
} from '@/lib/schema';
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
async function convert<K extends 'document_import_bytes' | 'document_import_pdf_ocr'>(
  command: K,
  encode: () => Promise<Ipc[K]['args']>,
  options: ExtractOptions = {},
): Promise<ImportedDocument> {
  return parse(await run(command, encode, options));
}

async function run<
  K extends
    'document_import_bytes' | 'document_import_pdf_ocr' | 'document_pdf_page_text',
>(
  command: K,
  encode: () => Promise<Ipc[K]['args']>,
  { signal }: ExtractOptions = {},
): Promise<unknown> {
  if (signal?.aborted) throw new Error('cancelled:the import was cancelled');
  const args = await encode();
  // Encoding a large document takes a moment, and nothing was listening.
  if (signal?.aborted) throw new Error('cancelled:the import was cancelled');
  const jobId = `import-${nanoid(12)}`;
  const cancel = () =>
    void invoke('document_import_cancel', { jobId }).catch(() => undefined);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await invoke(command, { ...args, jobId });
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
  async pdfPageTexts(asset, pages, options) {
    const answer = PdfPageTextsSchema.parse(
      await run(
        'document_pdf_page_text',
        async () => ({ assetId: asset.assetId, pages: [...new Set(pages)] }),
        options,
      ),
    );
    return new Map(answer.map(({ page, text }) => [page, text]));
  },
};
