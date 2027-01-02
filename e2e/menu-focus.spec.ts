import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

async function seed(page: Page) {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { useLibraryStore } = await load('/src/lib/state/libraryStore.ts');
    const { createCourse, createNote, createTask, TagSchema } = await load(
      '/src/lib/schema/index.ts',
    );
    await library.upsertCourse(createCourse({ id: 'c1', name: 'Biology' }));
    await library.upsertTag(TagSchema.parse({ id: 't1', name: 'exam' }));
    await library.upsertNotes(
      Array.from({ length: 6 }, (_, i) =>
        createNote({
          id: 'n' + i,
          title: 'Lecture ' + i,
          courseId: 'c1',
          updatedAt: new Date(Date.UTC(2026, 1, 1, 0, 0, -i)).toISOString(),
        }),
      ),
    );
    for (let i = 0; i < 4; i++)
      await library.upsertTask(createTask({ id: 'k' + i, title: 'Task ' + i, order: i }));
    await useLibraryStore.getState().bootstrap();
  });
}

test('the keyboard stays in the note list after every menu action', async ({ page }) => {
  await seed(page);
  const row = (id: string) => page.locator(`[data-note-id="${id}"]`);
  /** Each step is the start of a label, as macOS type-select takes it. */
  const choose = async (id: string, ...path: string[]) => {
    await row(id).focus();
    await page.keyboard.press('Shift+F10');
    for (const [depth, label] of path.entries()) {
      await expect(page.getByRole('menu')).toHaveCount(depth + 1);
      await page.keyboard.type(label);
      await page.keyboard.press(depth < path.length - 1 ? 'ArrowRight' : 'Enter');
    }
    await expect(page.getByRole('menu')).toHaveCount(0);
  };
  await row('n1').click();

  await choose('n1', 'pin');
  await expect(row('n1')).toBeFocused();
  await choose('n1', 'unpin');
  await expect(row('n1')).toBeFocused();
  await choose('n1', 'add', 'exam');
  await expect(row('n1')).toBeFocused();
  await choose('n1', 'remove', 'exam');
  await expect(row('n1')).toBeFocused();
  await expect(row('n1')).toHaveAttribute('aria-selected', 'true');

  // The row leaves: the next one has the keyboard, and the arrows still work.
  await choose('n2', 'archive');
  await expect(row('n2')).toHaveCount(0);
  await expect(row('n3')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row('n4')).toBeFocused();
  // The last row: the one before it.
  await row('n5').click();
  await choose('n5', 'archive');
  await expect(row('n4')).toBeFocused();

  // Several notes stay selected through an action that keeps them in the list.
  await row('n0').click();
  await row('n3').click({ modifiers: ['ControlOrMeta'] });
  await choose('n3', 'add', 'exam');
  await expect(row('n3')).toBeFocused();
  await expect(row('n0')).toHaveAttribute('aria-selected', 'true');
  await expect(row('n3')).toHaveAttribute('aria-selected', 'true');
});

test('a mouse menu leaves the keyboard on the task that took the row', async ({
  page,
}) => {
  await seed(page);
  await page
    .getByRole('button', { name: /^Tasks/ })
    .first()
    .click();
  const task = (id: string) =>
    page.locator(`.nb-task-rows [data-task-id="${id}"] [data-task-open]`);
  const act = async (id: string, label: RegExp) => {
    await task(id).click();
    await task(id).click({ button: 'right' });
    await page.getByRole('menuitem', { name: label }).click();
  };
  await act('k1', /Trash/);
  await expect(task('k1')).toHaveCount(0);
  await expect(task('k2')).toBeFocused();
  await act('k2', /complete|done/i);
  await expect(task('k2')).toHaveCount(0);
  await expect(task('k3')).toBeFocused();
});

test('the sidebar keeps the keyboard through a dialog and a deletion', async ({
  page,
}) => {
  await seed(page);
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    const { createSection } = await load('/src/lib/schema/index.ts');
    for (const i of [1, 2, 3])
      await library.upsertSection(
        createSection({ id: 's' + i, courseId: 'c1', name: 'Week ' + i, order: i }),
      );
    await (
      await load('/src/lib/state/libraryStore.ts')
    ).useLibraryStore
      .getState()
      .bootstrap();
  });
  page.on('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Expand', exact: true }).first().click();
  const row = (id: string) => page.locator(`[data-sidebar-row="${id}"]`);
  await row('s2').click();
  await row('s2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename section' }).click();
  await expect(page.getByRole('dialog').getByRole('textbox').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row('s2')).toBeFocused();

  await row('s2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete section' }).click();
  await expect(row('s2')).toHaveCount(0);
  await expect(row('s3')).toBeFocused();
});

test('a dialog opened from a keyboard menu returns to the note', async ({ page }) => {
  await seed(page);
  const row = page.locator('[data-note-id="n1"]');
  await row.click();
  await page.keyboard.press('Shift+F10');
  await page.keyboard.type('export');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(row).toBeFocused();
});
