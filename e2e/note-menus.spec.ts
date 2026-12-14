import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('keyboard navigation returns from a submenu to the original note', async ({
  page,
}) => {
  await openApp(page);
  const study = page.getByRole('option', { name: /^Study tools/ });
  await study.focus();
  await study.press('Shift+F10');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('m');
  await page.keyboard.press('ArrowRight');
  const move = page.getByRole('menu', { name: 'Move to' });
  await expect(move).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(move).toBeHidden();
  await expect(page.getByRole('menu')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(study).toBeFocused();
});

test('moving a selection from the row menu files both notes', async ({ page }) => {
  await openApp(page);
  const study = page.getByRole('option', { name: /^Study tools/ });
  const start = page.getByRole('option', { name: /^Start here/ });
  await study.click();
  await start.click({ modifiers: ['Shift'] });
  await start.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Inbox' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page
    .getByRole('button', { name: /^Inbox/ })
    .first()
    .click();
  await expect(study).toBeVisible();
  await expect(start).toBeVisible();
});

test('a tag created from a note menu can be removed there', async ({ page }) => {
  await openApp(page);
  const study = page.getByRole('option', { name: /^Study tools/ });
  await study.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add tag' }).click();
  await page.getByRole('menuitem', { name: /New tag/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Add tag' });
  await dialog.getByRole('textbox').fill('Exam');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await study.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove tag' }).click();
  await page.getByRole('menuitem', { name: 'Exam' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await study.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add tag' }).click();
  await expect(page.getByRole('menuitem', { name: 'Exam' })).toBeVisible();
});
