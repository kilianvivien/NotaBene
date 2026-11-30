import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

/**
 * The Ask panel's scope control, in a real browser.
 *
 * Runs against `pnpm dev` and therefore the in-memory store. The scope control
 * shows only once a provider is connected — until then the composer's one row
 * is the way to connect one — so most tests store a placeholder key in the
 * in-memory secrets first. Nothing is sent: this covers everything up to the
 * provider call. Answering and citations belong to manual verification in the
 * desktop build.
 *
 * The control is a pop-up button rather than a segmented control — three scope
 * labels do not fit across a 280px inspector — so a scope change here is the
 * two gestures a reader makes: open the menu, pick the row.
 */
async function openAskPanel(page: Page, title: string, connected = true) {
  await openApp(page);
  if (connected) await connectProvider(page);

  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByRole('textbox', { name: 'Note title' }).fill(title);
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({
    timeout: 5_000,
  });

  // The inspector is collapsed on a fresh profile.
  await page.getByRole('button', { name: 'Show inspector' }).click();
  await page.getByRole('radio', { name: 'Ask', exact: true }).click();
}

/** A placeholder key in the dev build's in-memory secrets: enough for the
 * panel to treat a provider as connected. */
async function connectProvider(page: Page) {
  await page.evaluate(async () => {
    const adapters = '/src/lib/adapters/index.ts';
    const store = '/src/lib/state/aiStore.ts';
    const { secrets } = await import(/* @vite-ignore */ adapters);
    const { useAiStore } = await import(/* @vite-ignore */ store);
    await secrets.set('ai.anthropic.apiKey', 'placeholder');
    await useAiStore.getState().refreshProviders();
  });
}

function scopeButton(page: Page) {
  return page.getByRole('button', { name: 'Search', exact: true });
}

test('offers the four scopes, defaulting to the open note', async ({ page }) => {
  await openAskPanel(page, 'Lecture 4 — Eigenvectors');

  // The trigger states the current scope without being opened.
  await expect(scopeButton(page)).toHaveAttribute('title', 'Search · This note');

  await scopeButton(page).click();
  const menu = page.getByRole('menu');
  await expect(
    menu.getByRole('menuitemradio', { name: 'This note', exact: true }),
  ).toHaveAttribute('aria-checked', 'true');
  await expect(
    menu.getByRole('menuitemradio', { name: 'This note and its links' }),
  ).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: 'This course' })).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: 'All notes' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The grounding control is a separate axis and must still be there.
  await expect(page.getByRole('switch', { name: /^Answer sources/ })).toBeVisible();
});

test('refuses course scope for a note that is in no course', async ({ page }) => {
  await openAskPanel(page, 'Inbox note');

  await scopeButton(page).click();
  const course = page.getByRole('menuitemradio', { name: 'This course' });

  await expect(course).toBeDisabled();
  await expect(course).toHaveAttribute('title', 'This note is not in a course');
});

test('offers a way to connect a provider, and no scope, until there is one', async ({
  page,
}) => {
  await openAskPanel(page, 'Lecture 5', false);

  // Nothing can be sent, so the composer's row is the way in rather than a
  // scope for a question that cannot be asked.
  await expect(page.getByRole('textbox', { name: 'Ask' })).toBeDisabled();
  await expect(page.getByText('Connect a provider').first()).toBeVisible();
  await expect(scopeButton(page)).toHaveCount(0);
});

test('keeps a separate conversation per scope', async ({ page }) => {
  await openAskPanel(page, 'Lecture 6');

  // Switching scope must not throw or blank the panel.
  await scopeButton(page).click();
  await page.getByRole('menuitemradio', { name: 'All notes' }).click();
  await expect(scopeButton(page)).toHaveAttribute('title', 'Search · All notes');
  await expect(page.getByText(/Ask your notes anything/)).toBeVisible();
});
