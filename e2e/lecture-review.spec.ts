import { expect, test, type Page } from '@playwright/test';
import { openApp } from './app';

/**
 * The lecture review from the player to the note, against a stubbed provider:
 * the popover, the Review tab, one write, and one undo.
 */
async function seedLecture(page: Page, transcribed = true) {
  await page.evaluate(async (withTranscript) => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { library } = await load('/src/lib/adapters/index.ts');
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
    const note = await commands.createNoteCommand({
      title: 'Elasticity',
      doc: {
        type: 'doc',
        content: [
          p('Elastic: raise the price, lose revenue', 5000),
          p('Inelastic: insulin', 60000),
          ...(withTranscript
            ? [
                {
                  type: 'heading',
                  attrs: { level: 2 },
                  content: [{ type: 'text', text: 'Transcript' }],
                },
                p('3:00 · English · transcribed on this Mac'),
                p('Demand is more elastic in the long run.', 20000),
                p('Slope is not elasticity. That will be on the midterm.', 70000),
                p('Read chapter four before Friday.', 120000),
              ]
            : []),
        ],
      },
    });
    await library.upsertAttachment({
      id: 'rec-1',
      noteId: note.value.id,
      assetId: 'a'.repeat(64),
      name: 'Lecture.m4a',
      createdAt: '2026-11-18T08:00:00.000Z',
      annotations: [],
      url: null,
      fetchedAt: null,
    });
    useUiStore.getState().selectNote(note.value.id);
    await useEditorStore.getState().openNote(note.value.id);
  }, transcribed);
}

async function enableProvider(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'AI providers' }).click();
  await page
    .getByRole('button', { name: /Ollama/ })
    .first()
    .click();
  await page.getByRole('checkbox', { name: 'Use this local runtime' }).check();
  await page.getByRole('button', { name: 'Close' }).click();
}

test('reviews a lecture, adds what was accepted at once, and undoes it', async ({
  page,
}) => {
  await page.route('**/chat/completions', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                missed: [{ note: 0, said: 0, text: 'Demand is more elastic over time.' }],
                stressed: [{ said: 1, quote: 'That will be on the midterm' }],
                tasks: [
                  {
                    said: 2,
                    title: 'Read chapter 4',
                    kind: 'reading',
                    due: '2026-11-20',
                  },
                ],
              }),
            },
          },
        ],
      }),
    }),
  );
  await openApp(page, 'empty');
  await enableProvider(page);
  await seedLecture(page);

  const player = page.getByRole('region', { name: 'Lecture recording' });
  await player.getByRole('button', { name: 'Review against the recording' }).click();
  const popover = page.getByRole('dialog', { name: 'Review' });
  await expect(popover.getByRole('checkbox')).toHaveCount(3);
  await popover.getByRole('button', { name: 'Review', exact: true }).click();

  const panel = page.getByRole('complementary', { name: 'Details' });
  await expect(panel.getByText('Demand is more elastic over time.')).toBeVisible();
  await expect(panel.getByRole('listitem')).toHaveCount(3);
  // Nothing is written by asking, or by accepting.
  const editor = page.locator('.nb-prosemirror');
  await panel.getByRole('button', { name: 'Accept all — Points missed' }).click();
  await panel.getByRole('button', { name: /^Accept — “That will be/ }).click();
  await panel.getByRole('button', { name: /^Skip — Read chapter 4/ }).click();
  await expect(editor.locator('aside')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Add 2 to the note' }).click();
  await expect(panel.getByText('2 added.')).toBeVisible();
  await expect(editor.locator('aside')).toContainText('From the lecture · 0:20');
  await expect(editor.locator('mark')).toHaveText('That will be on the midterm');
  // The callout's anchor survived the editor: it has a play marker of its own.
  await expect(editor.locator('aside .nb-audio-anchor')).toHaveCount(1);

  await panel.getByRole('button', { name: 'Undo' }).click();
  await expect(panel.getByText('Put back as it was.')).toBeVisible();
  await expect(editor.locator('aside')).toHaveCount(0);
  await expect(editor.locator('mark')).toHaveCount(0);
});

test('explains that a recording has to be transcribed first', async ({ page }) => {
  await openApp(page, 'empty');
  await seedLecture(page, false);
  await page
    .getByRole('region', { name: 'Lecture recording' })
    .getByRole('button', { name: 'Review against the recording' })
    .click();
  const popover = page.getByRole('dialog', { name: 'Review' });
  await expect(popover.getByText(/needs a transcript|transcribed first/)).toBeVisible();
  await expect(popover.getByRole('checkbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
});

test('offers a wrap-up for the recording just kept, until dismissed', async ({
  page,
}) => {
  await openApp(page, 'empty');
  await seedLecture(page);
  await page.evaluate(async () => {
    const path = '/src/lib/state/recordingStore.ts';
    const { useRecordingStore } = await import(/* @vite-ignore */ path);
    const editor = '/src/lib/state/editorStore.ts';
    const { useEditorStore } = await import(/* @vite-ignore */ editor);
    useRecordingStore.setState({
      justKept: { noteId: useEditorStore.getState().note.id, recordingId: 'rec-1' },
    });
  });
  const wrapUp = page.getByRole('group', { name: 'Lecture kept' });
  await wrapUp.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('dialog', { name: 'Review' })).toBeVisible();
  await page.keyboard.press('Escape');
  await wrapUp.getByRole('button', { name: 'Summary' }).click();
  await expect(page.getByRole('dialog', { name: /Summarize/ })).toContainText(
    'Elasticity',
  );
  await page.keyboard.press('Escape');
  await wrapUp.getByRole('button', { name: 'Dismiss' }).click();
  await expect(wrapUp).toBeHidden();
});
