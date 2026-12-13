import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

/**
 * Slides beside the note, on a real PDF: the pane, turning it without losing
 * the caret, the anchors it leaves, and the slide's text reaching the review.
 */
function pdf(pages: string[]): string {
  const objects: string[] = [];
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((text, index) => {
    const stream = `BT /F1 36 Tf 60 280 Td (${text}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Contents ${5 + index * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const at = out.length;
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  return `${out}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}

async function seed(page: Page) {
  await page.evaluate(
    async (file) => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const commands = await load('/src/lib/commands/index.ts');
      const { useUiStore } = await load('/src/lib/state/uiStore.ts');
      const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
      const note = await commands.createNoteCommand({ title: 'Electrochemistry' });
      await commands.addAttachmentCommand(
        note.value.id,
        new File([file], 'Week 4.pdf', { type: 'application/pdf' }),
      );
      useUiStore.getState().selectNote(note.value.id);
      await useEditorStore.getState().openNote(note.value.id);
    },
    pdf(['The Nernst equation', 'Galvanic cells', 'Electrolysis']),
  );
}

test('keeps a slide beside the note, and remembers which one each block was typed on', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await seed(page);
  const editor = page.locator('.nb-prosemirror');
  await editor.click();
  await page.keyboard.press('Meta+Alt+y');
  const pane = page.getByRole('complementary', { name: 'Slides' });
  await expect(pane.getByRole('img', { name: 'Slide 1 of 3' })).toBeVisible();
  await expect(editor).toBeFocused();

  await page.keyboard.type('E depends on concentration');
  await page.keyboard.press('Meta+Alt+BracketRight');
  await expect(pane.getByRole('img', { name: 'Slide 2 of 3' })).toBeVisible();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type('anode oxidises');
  // The buttons leave the caret alone too.
  await pane.getByRole('button', { name: 'Next Slide' }).click();
  await expect(editor).toBeFocused();
  await expect(pane.getByRole('button', { name: 'Next Slide' })).toBeDisabled();
  await page.keyboard.press('Enter');
  await page.keyboard.type('needs a supply');
  await expect(editor.locator('[data-slide-anchor$="@1"]')).toContainText('E depends');
  await expect(editor.locator('[data-slide-anchor$="@2"]')).toContainText('anode');
  await expect(editor.locator('[data-slide-anchor$="@3"]')).toContainText('supply');
  if (process.env.NB_SHOTS) {
    await editor.locator('[data-slide-anchor$="@2"]').hover();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.NB_SHOTS}/slides-light.png` });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.NB_SHOTS}/slides-dark.png` });
    await page.emulateMedia({ colorScheme: 'light' });
  }

  // Back to a slide from what was written on it, and by its number.
  await editor.locator('[data-slide-anchor$="@1"]').hover();
  await page.getByRole('button', { name: 'Show slide 1' }).click();
  await expect(pane.getByRole('img', { name: 'Slide 1 of 3' })).toBeVisible();
  await pane.getByRole('textbox', { name: 'Go to slide' }).fill('3');
  await page.keyboard.press('Enter');
  await expect(pane.getByRole('img', { name: 'Slide 3 of 3' })).toBeVisible();

  // Asking for the inspector takes the place back.
  await page.keyboard.press('Meta+Alt+i');
  await expect(pane).toBeHidden();
  const details = page.getByRole('complementary', { name: 'Details' });
  await expect(details).toBeVisible();
  await page.keyboard.press('Meta+Alt+y');
  await expect(pane.getByRole('img', { name: 'Slide 3 of 3' })).toBeVisible();
  await pane.getByRole('button', { name: 'Close slides' }).click();
  await expect(details).toBeVisible();

  // Anchors are saved with the note, and the full reader hands a page over.
  await page
    .getByRole('radio', { name: 'Links' })
    .or(page.getByRole('button', { name: 'Links' }))
    .first()
    .click();
  await details.getByRole('button', { name: 'Preview' }).first().click();
  const reader = page.getByRole('dialog', { name: 'Week 4.pdf' });
  await reader.getByRole('button', { name: 'Next page' }).click();
  await reader.getByRole('button', { name: 'Show beside the note' }).click();
  await expect(reader).toBeHidden();
  await expect(pane.getByRole('img', { name: 'Slide 2 of 3' })).toBeVisible();
});

test('gives the review the words on the slides', async ({ page }) => {
  let sent = '';
  await page.route('**/chat/completions', (route) => {
    sent = route.request().postData() ?? '';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify({ missed: [], stressed: [], tasks: [] }) },
          },
        ],
      }),
    });
  });
  await openApp(page, 'empty');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'AI providers' }).click();
  await page
    .getByRole('button', { name: /Ollama/ })
    .first()
    .click();
  await page.getByRole('checkbox', { name: 'Use this local runtime' }).check();
  await page.getByRole('button', { name: 'Close' }).click();
  await seed(page);
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    const { note } = useEditorStore.getState();
    const [deck] = await library.listAttachments(note.id);
    const p = (text: string, attrs: object) => ({
      type: 'paragraph',
      attrs,
      content: [{ type: 'text', text }],
    });
    const said = { recordingId: 'rec-1', offsetMs: 20000 };
    useEditorStore.getState().applyDoc({
      type: 'doc',
      content: [
        p('E depends on concentration', {
          slideAnchor: { attachmentId: deck.id, page: 1 },
        }),
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Transcript' }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: '1:00 · English' }] },
        p('The nurse equation gives the potential.', { audioAnchor: said }),
      ],
    });
    await useEditorStore.getState().flush();
    await library.upsertAttachment({
      ...deck,
      id: 'rec-1',
      assetId: 'a'.repeat(64),
      name: 'Lecture.m4a',
    });
    const { attachmentsChanged } = await load('/src/lib/state/attachmentStore.ts');
    attachmentsChanged();
  });
  await page
    .getByRole('region', { name: 'Lecture recording' })
    .getByRole('button', { name: 'Review against the recording' })
    .click();
  const popover = page.getByRole('dialog', { name: 'Review' });
  // Said before anything leaves the Mac.
  await expect(popover.getByText(/text of the slides/)).toBeVisible();
  await popover.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(page.getByText('the review found nothing to add')).toBeVisible();
  await expect(page.getByText(/could not be read/)).toBeHidden();
  expect(sent).toContain('The Nernst equation');
  expect(sent).not.toContain('Galvanic cells');
});

test('opens a PDF match from the palette on the exact slide', async ({ page }) => {
  await openApp(page, 'empty');
  await seed(page);
  // Only the native adapter indexes PDFs. Return its query shape over the
  // real attachment and let the webview load the PDF and navigate normally.
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const [note] = await library.queryNotes({ scope: 'live' });
    const [attachment] = await library.listAttachments(note.id);
    const original = library.queryNotes.bind(library);
    library.queryNotes = async (q: { pdfPages?: boolean }) =>
      q.pdfPages
        ? [
            {
              ...note,
              snippet: '<mark>Galvanic</mark> cells',
              pdfHit: { attachmentId: attachment.id, page: 2 },
            },
          ]
        : original(q);
    useUiStore.getState().setCommandPaletteOpen(true);
  });
  const commands = page.getByRole('dialog', { name: 'Commands' });
  await commands.getByRole('combobox').fill('Galvanic');
  await expect(commands).toContainText('p. 2');
  await commands.getByRole('combobox').press('Enter');
  await expect(page.getByRole('img', { name: 'Slide 2 of 3' })).toBeVisible();
});
