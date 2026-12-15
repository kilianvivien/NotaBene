import { expect, test } from '@playwright/test';
import { openApp } from './app';

/**
 * Smoke test for the shell. Runs against `pnpm dev`, which uses the in-memory
 * store — so this covers the create → type → autosave → list-refresh loop
 * without needing a Tauri build.
 */
test('creates a note and reflects its title in the list', async ({ page }) => {
  await openApp(page);

  await expect(page.getByRole('button', { name: 'All notes' }).first()).toBeVisible();

  await page.getByRole('button', { name: 'New note' }).click();

  const title = page.getByRole('textbox', { name: 'Note title' });
  await expect(title).toBeVisible();
  await title.fill('Lecture 3 — Limits');

  await page
    .getByLabel('Start typing, or press / for blocks')
    .fill('A limit describes what a function approaches.');

  // Autosave is debounced; the status bar is the signal that it landed.
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({
    timeout: 5_000,
  });

  // The list reads from summaries, so this also proves it re-queried.
  await expect(page.getByRole('option', { name: /Lecture 3/ })).toBeVisible();
});

test('creates localized starter material on first run', async ({ page }) => {
  await openApp(page, 'sample');
  await expect(page.getByRole('option', { name: /Start here/ })).toBeVisible();
  await expect(
    page.getByText(
      'Your library stays on this Mac. NotaBene has no account, cloud sync, or telemetry.',
      { exact: true },
    ),
  ).toBeVisible();
});

test('offers to bring a library on first run', async ({ page }) => {
  await openApp(page, 'import');
  await expect(
    page.getByRole('dialog', { name: 'Import from another app' }),
  ).toBeVisible();
  // Importing replaces the starter material rather than arriving beside it.
  await expect(page.getByRole('option', { name: /Start here/ })).toHaveCount(0);
});

test('builds a real PDF in the browser export path', async ({ page }) => {
  await openApp(page);
  await page.keyboard.press('Meta+Shift+E');
  await expect(page.getByRole('dialog', { name: 'Export notes' })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const file = await download;
  const stream = await file.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).subarray(0, 5).toString()).toBe('%PDF-');
});

test('the welcome tour fits the minimum window and supports reduced motion and keyboard navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const welcome = page.getByRole('dialog', { name: 'Welcome to NotaBene' });
  await expect(welcome.getByRole('button', { name: 'Play the tour' })).toBeVisible();
  const tabs = welcome.getByRole('tab');
  await expect(tabs).toHaveCount(8);
  await tabs.first().focus();
  for (const tab of await tabs.all()) {
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(welcome.getByRole('tabpanel')).toHaveAccessibleName(
      (await tab.getAttribute('aria-label')) ?? '',
    );
    await expect(welcome).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('ArrowRight');
  }
  await expect(tabs.first()).toBeFocused();
});

test('keyboard undo and redo cross the note title and body after autosave', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.getByRole('button', { name: 'New note' }).click();
  const title = page.getByRole('textbox', { name: 'Note title' });
  const body = page.getByLabel('Start typing, or press / for blocks');
  await title.fill('First title');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await body.fill('Second edit');
  await body.press('Control+z');
  await expect(body).toHaveText('');
  await expect(title).toHaveValue('First title');
  await title.press('Control+z');
  await expect(title).not.toHaveValue('First title');
  await body.press('Control+Shift+z');
  await expect(title).toHaveValue('First title');
  await title.press('Control+y');
  await expect(body).toHaveText('Second edit');
});
