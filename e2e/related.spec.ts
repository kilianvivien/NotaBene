import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('lists related notes with their reason, and opens one', async ({ page }) => {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const commands = await load('/src/lib/commands/index.ts');
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    const doc = (text: string) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    const course = await commands.createCourseCommand({ name: 'Biochemistry' });
    await commands.createNoteCommand({
      title: 'Chemiosmosis',
      courseId: course.value.id,
      doc: doc('A proton gradient across the thylakoid membrane drives ATP synthase.'),
    });
    await commands.createNoteCommand({
      title: 'Reading list',
      doc: doc('Chapter 4 before Friday.'),
    });
    const note = await commands.createNoteCommand({
      title: 'Photosynthesis',
      doc: doc('Chlorophyll in the thylakoid membrane. A proton gradient makes ATP.'),
    });
    useUiStore.getState().selectNote(note.value.id);
    await useEditorStore.getState().openNote(note.value.id);
    useUiStore.getState().setInspectorTab('links');
  });
  const panel = page.getByRole('complementary', { name: 'Details' });
  await expect(panel.getByRole('heading', { name: 'Related notes' })).toBeVisible();
  const row = panel.getByRole('button', { name: /^Chemiosmosis/ });
  await expect(row).toContainText('Biochemistry · Shares:');
  await expect(row).toContainText('thylakoid');
  await expect(panel.getByText('Reading list')).toHaveCount(0);
  if (process.env.NB_SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.NB_SHOTS}/related.png` });
  }

  await row.click();
  await expect(page.locator('.nb-prosemirror')).toContainText('ATP synthase');
  await expect(panel.getByRole('button', { name: /^Photosynthesis/ })).toBeVisible();

  // A note about nothing else has no section at all.
  await page.getByText('Reading list').first().click();
  await expect(page.locator('.nb-prosemirror')).toContainText('Chapter 4');
  await expect(panel.getByRole('heading', { name: 'Related notes' })).toHaveCount(0);
});

test('a note marked not related stays away until Settings forgets it', async ({
  page,
}) => {
  await openApp(page, 'empty');
  const open = () =>
    page.evaluate(async () => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { useUiStore } = await load('/src/lib/state/uiStore.ts');
      const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
      const { library } = await load('/src/lib/adapters/index.ts');
      const notes = await library.queryNotes({ text: 'photosynthesis' });
      const other = await library.queryNotes({ text: 'chemiosmosis' });
      await useEditorStore.getState().openNote(other[0].id);
      useUiStore.getState().selectNote(notes[0].id);
      await useEditorStore.getState().openNote(notes[0].id);
      useUiStore.getState().setInspectorTab('links');
    });
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { createNoteCommand } = await load('/src/lib/commands/index.ts');
    const note = (title: string, text: string) =>
      createNoteCommand({
        title,
        doc: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
        },
      });
    await note('Chemiosmosis', 'A proton gradient across the thylakoid membrane.');
    await note('Photosynthesis', 'The thylakoid membrane holds a proton gradient.');
  });
  await open();
  const panel = page.getByRole('complementary', { name: 'Details' });
  const row = panel.getByRole('button', { name: /^Chemiosmosis/ });
  await expect(row).toBeVisible();
  const refuse = panel.getByRole('button', { name: 'Not related: Chemiosmosis' });
  await refuse.focus();
  await refuse.press('Enter');
  await expect(row).toHaveCount(0);
  await open();
  await expect(page.locator('.nb-prosemirror')).toContainText('holds a proton');
  await expect(row).toHaveCount(0);

  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    useUiStore.setState({ settingsOpen: true, settingsTab: 'dataStorage' });
  });
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const forget = settings.getByRole('button', { name: /^Forget: .*Chemiosmosis/ });
  await forget.scrollIntoViewIfNeeded();
  if (process.env.NB_SHOTS) {
    await page.screenshot({ path: `${process.env.NB_SHOTS}/refusals.png` });
  }
  await forget.click();
  await expect(settings.getByText(/^Nothing yet/)).toBeVisible();
  await page.keyboard.press('Escape');
  await open();
  await expect(row).toBeVisible();
});
