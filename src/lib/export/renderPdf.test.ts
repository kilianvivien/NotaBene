import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderPdf, type PdfReply, type PdfRequest } from './renderPdf';

const notesToPdf = vi.hoisted(() => vi.fn(async () => new Blob(['here'])));
vi.mock('./pdf', () => ({ notesToPdf }));

class FakeWorker extends EventTarget {
  terminate = vi.fn();
  constructor(private readonly answer: (worker: FakeWorker) => void) {
    super();
  }
  postMessage() {
    queueMicrotask(() => this.answer(this));
  }
  reply(data: PdfReply) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}
const request: PdfRequest = [[], new Map()];
const make = (worker: FakeWorker) => () => worker as unknown as Worker;

describe('renderPdf', () => {
  beforeEach(() => notesToPdf.mockClear());

  it('takes the worker’s document and ends the worker', async () => {
    const made = new Blob(['worker']);
    const worker = new FakeWorker((self) => self.reply({ blob: made }));
    expect(await renderPdf(request, undefined, make(worker))).toBe(made);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(notesToPdf).not.toHaveBeenCalled();
  });

  it('renders here when there is no worker, or it cannot load', async () => {
    await renderPdf(request, undefined, () => null);
    const broken = new FakeWorker((self) => self.dispatchEvent(new Event('error')));
    await renderPdf(request, undefined, make(broken));
    expect(notesToPdf).toHaveBeenCalledTimes(2);
    expect(broken.terminate).toHaveBeenCalledOnce();
  });

  it('reports a document that cannot be rendered instead of trying twice', async () => {
    const worker = new FakeWorker((self) => self.reply({ error: 'bad image' }));
    await expect(renderPdf(request, undefined, make(worker))).rejects.toThrow(
      'bad image',
    );
    expect(notesToPdf).not.toHaveBeenCalled();
  });

  it('ends the worker when the export is stopped', async () => {
    const stop = new AbortController();
    const worker = new FakeWorker(() => stop.abort());
    await expect(renderPdf(request, stop.signal, make(worker))).rejects.toThrow();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});
