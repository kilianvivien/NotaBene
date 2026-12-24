import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('the list and command suggestions preserve the matched lecture passage', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { createNoteCommand } = await load('/src/lib/commands/index.ts');
    const content = Array.from({ length: 80 }, (_, i) => ({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: i === 60 ? 'Lecture evidence' : 'Background material ' + i,
        },
      ],
    }));
    const result = await createNoteCommand({
      title: 'Lecture recording',
      doc: { type: 'doc', content },
    });
    const [row] = await library.queryNotes({ text: 'recording' });
    if (row.id !== result.value.id) throw new Error('missing lecture');
    library.semanticNotes = async () => [
      { ...row, semanticBlock: 61, snippet: 'Lecture evidence' },
    ];
  });
  const search = page.getByRole('combobox', { name: 'Search notes or commands' });
  await search.fill('paraphrase');
  const list = page.locator('.nb-note-rows');
  await expect(list).toContainText('Related transcript');
  const suggestion = page
    .locator('.nb-palette-hint')
    .filter({ hasText: 'Related transcript' });
  await expect(suggestion).toContainText('Lecture evidence');
  await suggestion.click();
  await expect(
    page.locator('.nb-prosemirror p').filter({ hasText: 'Lecture evidence' }),
  ).toBeInViewport();
});

test('a search that finds nothing offers the library’s own word', async ({ page }) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { createNoteCommand } = await load('/src/lib/commands/index.ts');
    await createNoteCommand({ title: 'Eigenvector lecture' });
    library.suggestWords = async (words: string[]) =>
      words.map((word) => (word === 'eigenvetcor' ? 'eigenvector' : null));
  });
  const search = page.getByRole('combobox', { name: 'Search notes or commands' });
  await search.fill('eigenvetcor');
  await expect(page.getByRole('option', { name: /Did you mean/ })).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('eigenvetcor');
  await page.getByRole('button', { name: 'Did you mean “eigenvector”?' }).click();
  await expect(search).toHaveValue('eigenvector');
  await expect(page.locator('.nb-note-rows')).toContainText('Eigenvector lecture');
  await expect(page.getByText(/Did you mean/)).toHaveCount(0);
});

test('a search says how many notes are still being read, until they are', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const left = [120, 0];
    library.meaningUnread = async () => left.shift() ?? 0;
  });
  const search = page.getByRole('combobox', { name: 'Search notes or commands' });
  await search.fill('anything');
  const line = page.getByText('120 notes are still being read.');
  await expect(line).toBeVisible();
  await expect(line).toHaveCount(0, { timeout: 8000 });
});
