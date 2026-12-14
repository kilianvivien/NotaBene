import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('navigates a year of notes across page boundaries with a full sidebar', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { useLibraryStore } = await load('/src/lib/state/libraryStore.ts');
    const { createCourse, createNote, createSection, TagSchema } = await load(
      '/src/lib/schema/index.ts',
    );
    for (let i = 0; i < 8; i++) {
      const courseId = 'course-' + i;
      await library.upsertCourse(
        createCourse({ id: courseId, name: 'Seminar ' + i, order: i }),
      );
      for (let j = 0; j < 15; j++) {
        await library.upsertSection(
          createSection({
            id: 's-' + i + '-' + j,
            courseId,
            name: 'Week ' + j,
            order: j,
          }),
        );
      }
    }
    for (let i = 0; i < 200; i++)
      await library.upsertTag(TagSchema.parse({ id: 'tag-' + i, name: 'Topic ' + i }));
    await library.upsertNotes(
      Array.from({ length: 1500 }, (_, i) =>
        createNote({
          id: 'n-' + i,
          title: 'Lecture ' + i,
          courseId: 'course-' + (i % 8),
          sectionId: 's-' + (i % 8) + '-' + (i % 15),
          tagIds: ['tag-' + (i % 200)],
          updatedAt: new Date(Date.UTC(2026, 1, 1, 0, 0, -i)).toISOString(),
        }),
      ),
    );
    await useLibraryStore.getState().bootstrap();
  });
  const expand = page.getByRole('button', { name: 'Expand', exact: true });
  await expect(expand).toHaveCount(8);
  await expand.first().click();
  await expect(page.getByText('Week 14', { exact: true })).toBeVisible();
  await expect(page.getByText('Topic 199', { exact: true })).toBeAttached();
  const list = page.getByRole('listbox', { name: 'Notes' });
  const row = (i: number) => list.locator('[data-note-index="' + i + '"]');
  await list.evaluate(
    (element) => (element.parentElement!.scrollTop = element.scrollHeight),
  );
  await row(199).click();
  await row(199).press('ArrowDown');
  await expect(row(200)).toBeFocused();
  await expect(row(200)).toHaveAttribute('aria-current', 'true');
  await row(200).press('Shift+ArrowDown');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(2);
  await row(201).press('Escape');
  await expect(list.getByRole('option', { selected: true })).toHaveCount(1);
  for (const end of [399, 599, 799, 999, 1199, 1399, 1499]) {
    await list.evaluate(
      (element) => (element.parentElement!.scrollTop = element.scrollHeight),
    );
    await expect(row(end)).toBeVisible();
  }
  await row(1499).click();
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(
    'Lecture 1499',
  );
});

test('search timing follows the painted list without recording the query', async ({
  page,
}) => {
  await openApp(page, 'empty');
  const search = page.getByRole('combobox', { name: 'Search notes or commands' });
  await search.fill('a private query');
  await expect
    .poll(() =>
      page.evaluate(() =>
        performance
          .getEntriesByName('notabene-search-paint', 'measure')
          .map((entry) => (entry as PerformanceMeasure).detail),
      ),
    )
    .toEqual([null]);
});
