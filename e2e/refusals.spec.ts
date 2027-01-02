import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

/** What the student refuses stays refused, and can be taken back in Settings. */

async function seed(page: Page) {
  await openApp(page, 'empty');
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const commands = await load('/src/lib/commands/index.ts');
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    const p = (text: string, offsetMs?: number) => ({
      type: 'paragraph',
      ...(offsetMs === undefined
        ? {}
        : { attrs: { audioAnchor: { recordingId: 'rec-1', offsetMs } } }),
      content: [{ type: 'text', text }],
    });
    const course = await commands.createCourseCommand({ name: 'Biochemistry' });
    await commands.createNoteCommand({
      title: 'Chemiosmosis',
      doc: {
        type: 'doc',
        content: [p('A proton gradient across the thylakoid membrane drives synthase.')],
      },
    });
    const note = await commands.createNoteCommand({
      title: 'Photosynthesis',
      courseId: course.value.id,
      doc: {
        type: 'doc',
        content: [
          p('Chlorophyll in the thylakoid membrane. A proton gradient drives it.'),
          {
            type: 'heading',
            attrs: { level: 2 },
            content: [{ type: 'text', text: 'Transcript' }],
          },
          p('3:00 · English · transcribed on this Mac'),
          p('tyloquoid one', 1000),
          p('tyloquoid two', 2000),
          p('tyloquoid three', 3000),
          p('the end', 4000),
        ],
      },
    });
    useUiStore.getState().selectNote(note.value.id);
    await useEditorStore.getState().openNote(note.value.id);
    useUiStore.getState().setInspectorTab('links');
  });
}

async function shot(page: Page, name: string) {
  if (!process.env.NB_SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${process.env.NB_SHOTS}/${name}.png` });
}

test('a note marked Not related stays away until Settings forgets it', async ({
  page,
}) => {
  await seed(page);
  const panel = page.getByRole('complementary', { name: 'Details' });
  const row = panel.getByRole('button', { name: /^Chemiosmosis/ });
  await expect(row).toBeVisible();
  await shot(page, 'refusals-related');
  await panel.getByRole('button', { name: 'Not related — Chemiosmosis' }).click();
  await expect(row).toHaveCount(0);

  // Another note and back: the list is read again.
  await page.getByText('Chemiosmosis').first().click();
  await expect(page.locator('.nb-prosemirror')).toContainText('drives synthase');
  await expect(panel.getByRole('button', { name: /^Photosynthesis/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('refused');
  await page.getByRole('button', { name: 'Refused suggestions' }).click();
  await page.getByText('Notes marked Not related').click();
  await expect(page.getByText(/Photosynthesis and Chemiosmosis/)).toBeVisible();
  await shot(page, 'refusals-settings');
  await page.getByRole('button', { name: /^Forget: Photosynthesis and/ }).click();
  await expect(page.getByText('Nothing refused yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByText('Photosynthesis').first().click();
  await expect(row).toBeVisible();
});

test('a word fixed three times in a transcript is offered to the course', async ({
  page,
}) => {
  await seed(page);
  const body = page.locator('.nb-prosemirror');
  const offer = page.getByText('You keep correcting “thylakoid” in transcripts.');
  for (const line of ['one', 'two', 'three']) {
    await expect(offer).toHaveCount(0);
    await body.getByText(`tyloquoid ${line}`).dblclick({ position: { x: 20, y: 8 } });
    await page.keyboard.type('thylakoid');
    await body.getByText('the end').click();
  }
  await expect(offer).toBeVisible();
  await shot(page, 'refusals-offer');
  await offer.locator('..').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(offer).toHaveCount(0);
  const terms = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
    return (await library.listCourseTerms(null)).map(
      (term: { term: string; status: string }) => [term.term, term.status],
    );
  });
  expect(terms).toContainEqual(['thylakoid', 'accepted']);
});

test('a completion dismissed three times is no longer offered', async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const commands = await load('/src/lib/commands/index.ts');
    const { useEditorStore } = await load('/src/lib/state/editorStore.ts');
    await commands.setCourseTermCommand({
      courseId: useEditorStore.getState().note.courseId,
      term: 'mitochondrie',
    });
  });
  const ghost = page.locator('.nb-completion-ghost');
  await page.locator('.nb-prosemirror').getByText('the end').click();
  await page.keyboard.press('End');
  for (let time = 0; time < 3; time += 1) {
    await expect(async () => {
      if (await ghost.count()) return;
      await page.keyboard.press('Alt+Backspace');
      await page.keyboard.type(' mito', { delay: 30 });
      await expect(ghost).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(ghost).toHaveCount(0);
    await page.keyboard.type(' and', { delay: 30 });
  }
  await page.keyboard.type(' mitoc', { delay: 60 });
  await expect(ghost).toHaveCount(0);
});
