import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('subscribes, reviews a deadline, then refreshes and removes the private feed', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { storage, web } = await load('/src/lib/adapters/index.ts');
    const { useLibraryAccessStore } = await load('/src/lib/state/libraryAccessStore.ts');
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    storage.accessStatus = async () => ({
      libraryDir: '/fixture',
      readOnly: false,
      newerLibrary: false,
      lockOwner: null,
    });
    web.fetchCalendar = async () =>
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:reading@school',
        'SUMMARY:Reading deadline',
        'DTSTART:20990310T100000',
        'DTEND:20990310T110000',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
    await useLibraryAccessStore.getState().refresh();
    useUiStore.getState().setCalendarImportOpen(true);
  });
  const dialog = page.getByRole('dialog', { name: 'Import a calendar' });
  const field = dialog.getByLabel('Private HTTPS calendar URL');
  await field.fill('https://school.example/export?key=private');
  await dialog.getByRole('button', { name: 'Subscribe', exact: true }).click();
  await expect(dialog).toContainText('Reading deadline');
  await expect(field).toHaveValue('');
  await expect(dialog).toContainText('1 change');
  await dialog.getByRole('button', { name: 'Apply changes' }).click();
  await expect(dialog).toContainText('Calendar updated.');
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect(dialog).toContainText('0 changes');
  await dialog.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(dialog.getByRole('button', { name: 'Refresh' })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    'key=private',
  );
});
