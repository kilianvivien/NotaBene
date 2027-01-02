/// <reference lib="webworker" />
/** The PDF renderer, off the render thread. See `renderPdf.ts`. */
import { notesToPdf } from './pdf';
import type { PdfReply, PdfRequest } from './renderPdf';

self.addEventListener('message', (event: MessageEvent<PdfRequest>) => {
  const reply = (message: PdfReply) => self.postMessage(message);
  notesToPdf(...event.data).then(
    (blob) => reply({ blob }),
    (error: unknown) =>
      reply({ error: error instanceof Error ? error.message : String(error) }),
  );
});
