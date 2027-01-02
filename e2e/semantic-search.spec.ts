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

test('a mistyped search offers a correction and applies it only on a click', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { createNoteCommand } = await load('/src/lib/commands/index.ts');
    await createNoteCommand({ title: 'Photosynthesis' });
    library.searchCorrections = async (query: { text?: string }) =>
      query.text === 'photosyntehsis'
        ? [{ from: 'photosyntehsis', to: 'photosynthesis' }]
        : [];
  });
  const search = page.getByRole('combobox', { name: 'Search notes or commands' });
  await search.fill('photosyntehsis');
  const offers = page.getByText('Did you mean “photosynthesis”?');
  // In the list and among the suggestions. The field keeps what was typed.
  await expect(offers).toHaveCount(2);
  await expect(search).toHaveValue('photosyntehsis');
  await offers.last().click();
  await expect(search).toHaveValue('photosynthesis');
  await expect(page.locator('.nb-note-rows')).toContainText('Photosynthesis');
  await expect(offers).toHaveCount(0);
});
