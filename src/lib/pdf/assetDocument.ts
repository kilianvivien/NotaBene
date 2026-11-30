import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import { assets } from '@/lib/adapters';
import { loadPdfjs } from './loadPdfjs';

const RANGE_SIZE = 256 * 1024;
const MAX_READ_SIZE = 1024 * 1024;

export class MissingPdfError extends Error {}

/** A small PDF needs only one read. For large PDFs on desktop, let the
 * parser request ranges as it navigates the document's cross-reference table. */
export async function loadAssetPdf(
  assetId: string,
  signal: AbortSignal,
  onRangeError: (error: unknown) => void,
): Promise<PDFDocumentLoadingTask> {
  const [pdfjs, asset] = await Promise.all([loadPdfjs(), assets.stat(assetId)]);
  signal.throwIfAborted();
  if (!asset) throw new MissingPdfError();

  const readRange = assets.readRange;
  if (!readRange || asset.bytes <= MAX_READ_SIZE) {
    const blob = await assets.get(assetId);
    if (!blob) throw new MissingPdfError();
    const data = new Uint8Array(await blob.arrayBuffer());
    signal.throwIfAborted();
    return pdfjs.getDocument({ data });
  }

  const initialData = new Uint8Array(await readRange(assetId, 0, RANGE_SIZE));
  const read = (start: number, end: number) => readRange(assetId, start, end);
  signal.throwIfAborted();
  let stopped = false;
  class AssetPdfRange extends pdfjs.PDFDataRangeTransport {
    override requestDataRange(start: number, end: number): void {
      void this.read(start, end).catch((error: unknown) => {
        if (!stopped && !signal.aborted) {
          stopped = true;
          onRangeError(error);
        }
      });
    }

    private async read(start: number, end: number): Promise<void> {
      if (stopped || signal.aborted) return;
      if (end - start <= MAX_READ_SIZE) {
        const bytes = new Uint8Array(await read(start, end));
        if (!stopped && !signal.aborted) this.onDataRange(start, bytes);
        return;
      }
      // A damaged cross-reference table can make PDF.js request the whole
      // file for recovery. Keep each IPC response bounded even in that case.
      const bytes = new Uint8Array(end - start);
      for (let offset = start; offset < end; offset += MAX_READ_SIZE) {
        if (stopped || signal.aborted) return;
        const chunk = await read(offset, Math.min(offset + MAX_READ_SIZE, end));
        bytes.set(new Uint8Array(chunk), offset - start);
      }
      if (!stopped && !signal.aborted) this.onDataRange(start, bytes);
    }

    override abort(): void {
      stopped = true;
    }
  }

  return pdfjs.getDocument({
    range: new AssetPdfRange(asset.bytes, initialData, true),
    rangeChunkSize: RANGE_SIZE,
    disableStream: true,
    disableAutoFetch: true,
  });
}
