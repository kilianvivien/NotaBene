import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tauriDocumentImportAdapter } from './tauriDocumentImportAdapter';

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), finish: (_value: unknown) => {} }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: bridge.invoke }));
// jsdom's Blob has no arrayBuffer(); the encoding is not what is under test.
vi.mock('@/lib/archive/base64', () => ({ encodeBlobBase64: async () => 'ZG9j' }));

const converted = {
  source: { filename: 'lecture.docx', format: 'docx' },
  markdown: 'Text',
  assets: [],
  metadata: { title: 'lecture' },
  diagnostics: { parser: 'anydoc', warnings: [], requiresOcr: false },
};

beforeEach(() => {
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation((command: string) => {
    if (command === 'document_import_cancel') return Promise.resolve();
    return new Promise((resolve) => {
      bridge.finish = resolve;
    });
  });
});

describe('tauriDocumentImportAdapter', () => {
  it('names each conversion so it can be killed, and kills it on abort', async () => {
    const controller = new AbortController();
    const running = tauriDocumentImportAdapter.extractBytes(
      new Blob(['doc']),
      'lecture.docx',
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(1));
    const [command, args] = bridge.invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(command).toBe('document_import_bytes');
    expect(args.jobId).toMatch(/^import-[\w-]+$/);

    controller.abort();
    expect(bridge.invoke).toHaveBeenCalledWith('document_import_cancel', {
      jobId: args.jobId,
    });
    bridge.finish(converted);
    await running;
  });

  it('starts nothing when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      tauriDocumentImportAdapter.extractBytes(new Blob(['doc']), 'a.docx', {
        signal: controller.signal,
      }),
    ).rejects.toThrow(/^cancelled:/);
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it('sends no cancel once the conversion has finished', async () => {
    const controller = new AbortController();
    const running = tauriDocumentImportAdapter.extractPdfWithOcr(
      new Blob(['%PDF']),
      'scan.pdf',
      [{ page: 1, text: 'Read' }],
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(1));
    bridge.finish({ ...converted, source: { filename: 'scan.pdf', format: 'pdf' } });
    await running;
    controller.abort();
    expect(bridge.invoke).toHaveBeenCalledTimes(1);
  });

  it('never starts a conversion cancelled while its document was encoded', async () => {
    const controller = new AbortController();
    const running = tauriDocumentImportAdapter.extractBytes(new Blob(['a']), 'a.md', {
      signal: controller.signal,
    });
    controller.abort();
    await expect(running).rejects.toThrow('cancelled:');
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it('reads slide text by asset id, never sending the file, and parses the answer', async () => {
    const load = vi.fn();
    const reading = tauriDocumentImportAdapter.pdfPageTexts(
      { assetId: 'ab12', load },
      [3, 1, 3],
    );
    await vi.waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(1));
    const [command, args] = bridge.invoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(command).toBe('document_pdf_page_text');
    expect(args).toEqual({ assetId: 'ab12', pages: [3, 1], jobId: expect.any(String) });
    bridge.finish([{ page: 1, text: 'Cours 4' }]);
    expect(await reading).toEqual(new Map([[1, 'Cours 4']]));
    expect(load).not.toHaveBeenCalled();
  });

  it('refuses an answer that is not page text', async () => {
    const reading = tauriDocumentImportAdapter.pdfPageTexts(
      { assetId: 'ab12', load: async () => null },
      [1],
    );
    await vi.waitFor(() => expect(bridge.invoke).toHaveBeenCalledTimes(1));
    bridge.finish([{ page: 0, text: 'x' }]);
    await expect(reading).rejects.toThrow();
  });
});
