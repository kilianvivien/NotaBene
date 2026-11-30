// @vitest-environment node

import { open } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { assets } from '@/lib/adapters';
import { annotatedPdf } from './fixtures/annotatedPdf';
import { loadAssetPdf, MissingPdfError } from './assetDocument';

vi.mock('./loadPdfjs', () => ({
  loadPdfjs: async () => import('pdfjs-dist/legacy/build/pdf.mjs'),
}));

afterEach(() => {
  vi.restoreAllMocks();
  delete assets.readRange;
});

it('opens a large PDF and reads its first page without loading the whole asset', async () => {
  const original = new TextDecoder().decode(annotatedPdf());
  const xref = original.indexOf('\nxref\n') + 1;
  const padding = ' '.repeat(3 * 1024 * 1024);
  const pdf = new TextEncoder().encode(
    original.slice(0, xref) +
      padding +
      original
        .slice(xref)
        .replace(`startxref\n${xref}`, `startxref\n${xref + padding.length}`),
  );
  vi.spyOn(assets, 'stat').mockResolvedValue({
    id: 'pdf',
    mime: 'application/pdf',
    bytes: pdf.length,
    createdAt: new Date().toISOString(),
  });
  const whole = vi.spyOn(assets, 'get');
  const read = vi.fn(
    async (_id: string, start: number, end: number) => pdf.slice(start, end).buffer,
  );
  assets.readRange = read;
  const failed = vi.fn();
  const task = await loadAssetPdf('pdf', new AbortController().signal, failed);
  try {
    const document = await task.promise;
    const firstPage = await document.getPage(1);
    const text = await firstPage.getTextContent();
    expect(text.items.some((item) => 'str' in item && item.str.includes('Rubisco'))).toBe(
      true,
    );
    expect(whole).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    const bytesRead = read.mock.calls.reduce(
      (sum, [, start, end]) => sum + end - start,
      0,
    );
    expect(bytesRead).toBeLessThan(pdf.length / 2);
    expect(read.mock.calls.every(([, start, end]) => end - start <= 1024 * 1024)).toBe(
      true,
    );
  } finally {
    await task.destroy();
  }
});

it('reports a missing asset before creating a PDF document', async () => {
  vi.spyOn(assets, 'stat').mockResolvedValue(null);
  await expect(
    loadAssetPdf('missing', new AbortController().signal, vi.fn()),
  ).rejects.toBeInstanceOf(MissingPdfError);
});

const benchPath = process.env.NB_BENCH_PDF;
it.skipIf(!benchPath)(
  'benchmarks first-page parsing on the native synthetic fixture',
  async () => {
    const file = await open(benchPath!, 'r');
    const { size } = await file.stat();
    vi.spyOn(assets, 'stat').mockResolvedValue({
      id: 'pdf',
      mime: 'application/pdf',
      bytes: size,
      createdAt: new Date().toISOString(),
    });
    vi.spyOn(assets, 'get').mockImplementation(async () => {
      const bytes = await file.readFile();
      // Model the old renderer's base64 decode separately from disk/IPC.
      return new Blob([Buffer.from(bytes.toString('base64'), 'base64')]);
    });
    const { loadPdfjs } = await import('./loadPdfjs');
    const pdfjs = await loadPdfjs();
    const warmup = pdfjs.getDocument({ data: annotatedPdf() });
    await warmup.promise;
    await warmup.destroy();
    async function firstPage() {
      const started = performance.now();
      const task = await loadAssetPdf('pdf', new AbortController().signal, vi.fn());
      try {
        const document = await task.promise;
        const page = await document.getPage(1);
        await page.getOperatorList();
        return performance.now() - started;
      } finally {
        await task.destroy();
      }
    }
    try {
      const wholeFile = await firstPage();
      let bytesRead = 0;
      assets.readRange = async (_id, start, end) => {
        const buffer = new Uint8Array(end - start);
        const { bytesRead: actual } = await file.read(buffer, 0, buffer.length, start);
        expect(actual).toBe(buffer.length);
        bytesRead += actual;
        return buffer.buffer;
      };
      const ranged = await firstPage();
      process.stdout.write(
        `PDF first-page operators: whole-file ${wholeFile.toFixed(1)} ms, ranged ${ranged.toFixed(1)} ms; ${bytesRead} / ${size} bytes read\n`,
      );
    } finally {
      await file.close();
    }
  },
);
