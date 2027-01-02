/**
 * Notes to PDF in a Web Worker, like the graph's layout (`graph/settling.ts`).
 *
 * pdfmake lays a document out in one go: a course of 190 notes froze the whole
 * window for over a second. The worker runs the same `notesToPdf`, so there is
 * still one renderer, and a stop ends it at once.
 */
export type PdfRequest = Parameters<typeof import('./pdf').notesToPdf>;
export type PdfReply = { blob: Blob } | { error: string };

function spawn(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./pdf.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

/** Resolves to `null` when the worker itself could not run: its code did not
 * load, or there are no workers here. A document it refuses is an error. */
function inWorker(
  request: PdfRequest,
  signal: AbortSignal | undefined,
  worker: Worker,
): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve, reject) => {
    const stop = () => reject(signal!.reason);
    signal?.addEventListener('abort', stop, { once: true });
    worker.addEventListener('message', ({ data }: MessageEvent<PdfReply>) => {
      if ('blob' in data) resolve(data.blob);
      else reject(new Error(data.error));
    });
    worker.addEventListener('error', () => resolve(null));
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

export async function renderPdf(
  request: PdfRequest,
  signal?: AbortSignal,
  makeWorker: () => Worker | null = spawn,
): Promise<Blob> {
  signal?.throwIfAborted();
  const worker = makeWorker();
  const blob = worker && (await inWorker(request, signal, worker));
  if (blob) return blob;
  const { notesToPdf } = await import('./pdf');
  return notesToPdf(...request);
}
