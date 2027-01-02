/**
 * PDF export with pictures the PDF library cannot read. One used to stop the
 * whole export, and only a real browser can decode them.
 */
import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('a WebP or a damaged picture does not stop a PDF', async ({ page }) => {
  await openApp(page, 'empty');
  const result = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { assets, dialog, library } = await load('/src/lib/adapters/index.ts');
    const { createNote } = await load('/src/lib/schema/index.ts');
    const { exportNotesCommand } = await load('/src/lib/commands/exportCommands.ts');
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 30;
    canvas.getContext('2d')!.fillRect(0, 0, 40, 30);
    const webp = await new Promise<Blob>((done) =>
      canvas.toBlob((blob) => done(blob!), 'image/webp'),
    );
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"></svg>';
    const pictures = [
      webp,
      new Blob([svg], { type: 'image/svg+xml' }),
      new Blob(['not a picture'], { type: 'image/gif' }),
    ];
    const content = [];
    for (const picture of pictures) {
      const { id } = await assets.put(picture);
      content.push({ type: 'image', attrs: { assetId: id, alt: '' } });
    }
    await library.upsertNotes([
      createNote({ id: 'n1', title: 'Pictures', doc: { type: 'doc', content } }),
    ]);
    // Asked for only once the PDF is drawn.
    let drawn = false;
    dialog.saveFile = async () => {
      drawn = true;
      return null;
    };
    const { message } = await exportNotesCommand(['n1'], {
      format: 'pdf',
      layout: 'combined',
      includeToc: false,
      language: 'en',
    });
    return { type: webp.type, drawn, message };
  });
  expect(result).toEqual({
    type: 'image/webp',
    drawn: true,
    message: 'Export cancelled',
  });
});
