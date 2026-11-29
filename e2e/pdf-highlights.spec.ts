import { expect, test } from '@playwright/test';
import { openApp } from './app';

/**
 * Highlights made elsewhere (plan §5 item 2), in a real browser on a real
 * pdf.js: attaching an annotated PDF reads its highlights in, and reading the
 * file again adds nothing.
 */
test('reads a PDF’s own highlights when it is attached, once', async ({ page }) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const commands = await load('/src/lib/commands/index.ts');
    const { annotatedPdf } = await load('/src/lib/pdf/fixtures/annotatedPdf.ts');
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    const note = await commands.createNoteCommand({ title: 'Photosynthesis reading' });
    useUiStore.getState().selectNote(note.value.id);
    await useEditorStore.getState().openNote(note.value.id);
    useUiStore.getState().setInspectorTab('links');
    (window as unknown as { annotated: File }).annotated = new File(
      [annotatedPdf()],
      'Rubisco.pdf',
      { type: 'application/pdf' },
    );
  });

  // Through the Attachments tab's own file input, as a student adds one.
  const input = page.locator('.nb-attachments input[type="file"]');
  const handle = await page.evaluateHandle(
    () => (window as unknown as { annotated: File }).annotated,
  );
  await input.evaluate((element, file) => {
    const transfer = new DataTransfer();
    transfer.items.add(file as File);
    (element as HTMLInputElement).files = transfer.files;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, handle);
  await expect(page.getByText('3 highlights read from Rubisco.pdf')).toBeVisible();

  await page.getByRole('button', { name: 'Preview attachment' }).first().click();
  await page.getByRole('button', { name: 'Highlights & notes' }).click();
  const list = page.getByRole('complementary', { name: 'Highlights & notes' });
  await expect(list.getByText('Rubisco fixes carbon in the stroma.')).toBeVisible();
  await expect(list.getByText('Key enzyme')).toBeVisible();
  await expect(list.getByText('Ask about C4 plants')).toBeVisible();
  await expect(list.locator('.nb-pdf-highlight-origin')).toHaveCount(3);

  await list.getByRole('button', { name: 'Read highlights from the file' }).click();
  await expect(page.getByText('Nothing new in the file')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(3);
});
