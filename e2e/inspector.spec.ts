import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('inspector shortcuts open the requested group and keep navigation in reach', async ({
  page,
}) => {
  await openApp(page);
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByRole('button', { name: 'Show inspector' }).click();
  const pane = page.getByRole('complementary', { name: 'Details' });
  const info = pane.getByRole('radio', { name: 'Info' });
  const links = pane.getByRole('radio', { name: 'Links' });
  await pane.getByRole('button', { name: 'Linked notes 0' }).click();
  await expect(links).toBeFocused();
  await expect(pane.locator('h3').first()).toHaveText('Linked notes');
  await links.press('ArrowLeft');
  await expect(pane.getByRole('radio', { name: 'Versions' })).toBeChecked();
  await page.keyboard.press('ArrowLeft');
  await expect(info).toBeFocused();
  await pane.getByRole('button', { name: 'Attachments 0' }).click();
  await expect(pane.locator('h3').first()).toHaveText('Attachments');
  await info.click();
  await page.evaluate(async () => {
    const modulePath = '/src/lib/i18n/index.ts';
    const { setLocale } = await import(/* @vite-ignore */ modulePath);
    setLocale('fr');
  });
  const details = page.getByRole('complementary', { name: 'Détails' });
  await expect(details.getByText('Pièces jointes')).toBeVisible();
  for (const radio of await details.getByRole('radio').all()) {
    await radio.click();
    await expect(radio).toBeChecked();
    const body = details.locator('.nb-inspector-swap');
    await expect
      .poll(() => body.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBe(0);
  }
});

test('the inspector borrows list space only while the editor needs it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openApp(page);
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Show inspector' });
  await toggle.click();
  await expect(list).toBeHidden();
  await expect
    .poll(() => page.getByRole('main').evaluate((el) => el.clientWidth))
    .toBeGreaterThanOrEqual(300);
  await page.setViewportSize({ width: 1240, height: 800 });
  await expect(list).toBeVisible();
  await page.setViewportSize({ width: 900, height: 600 });
  await expect(list).toBeHidden();
  await toggle.click();
  await expect(list).toBeVisible();
});
