import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('course icons work by keyboard and leave room for a custom symbol', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openApp(page);
  await page.getByRole('button', { name: 'New course' }).click();
  const sheet = page.getByRole('dialog', { name: 'New course' });
  const name = sheet.getByRole('textbox', { name: 'Course name' });
  await expect(name).toBeFocused();
  await name.fill('Astronomy');
  const icon = sheet.getByRole('textbox', { name: 'Icon' });
  const choices = sheet.getByRole('radiogroup', { name: 'Choose an icon' });
  await expect(choices.getByRole('radio').last()).toBeInViewport({ ratio: 1 });
  await icon.fill('🌌');
  await expect(choices.getByRole('radio', { checked: true })).toHaveCount(0);
  await choices.getByRole('radio', { name: '🧪' }).press('ArrowRight');
  const telescope = choices.getByRole('radio', { name: '🔭' });
  await expect(telescope).toBeFocused();
  await expect(telescope).toBeChecked();
  await expect(icon).toHaveValue('🔭');
  await telescope.press('ArrowDown');
  await expect(icon).toHaveValue('🌿');
  await page.keyboard.press('ArrowUp');
  await expect(sheet.getByRole('button', { name: 'Confirm' })).toBeInViewport();
  await sheet.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('button', { name: 'Astronomy' })).toContainText('🔭');
});

test('the checked card gets opening focus and follows the arrow keys', async ({
  page,
}) => {
  await openApp(page);
  await page.keyboard.press('Alt+Meta+F');
  const styles = page.getByRole('radiogroup', { name: 'Card style' });
  const mixed = styles.getByRole('radio', { name: 'Mixed' });
  await expect(mixed).toBeFocused();
  await mixed.press('ArrowLeft');
  await expect(styles.getByRole('radio', { name: 'Cloze deletion' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(styles).toBeHidden();
});

test('a date can be chosen inside the task dialog', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const path = '/src/lib/state/uiStore.ts';
    const { useUiStore } = await import(/* @vite-ignore */ path);
    useUiStore.getState().openTaskDialog({ title: 'Read chapter 3' });
  });
  const dialog = page.getByRole('dialog', { name: 'New task' });
  const due = dialog.getByRole('button', { name: 'Due', exact: true });
  await due.click();
  // A real click: it fails if the dialog covers the calendar.
  await page.getByRole('button', { name: 'Tomorrow' }).click();
  await expect(due).not.toContainText('No date');
  await expect(due).toBeFocused();
  await due.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Tomorrow' })).toHaveCount(0);
  await expect(dialog).toBeVisible();
});
