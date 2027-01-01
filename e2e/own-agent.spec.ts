import { expect, test } from '@playwright/test';
import { openApp } from './app';
import { fakeOwnAgent } from './own-agent';

const log = (page: import('@playwright/test').Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __acp: { opened: number; closed: number; sent: unknown[] };
        }
      ).__acp,
  );

test('the student’s own agent: chosen, spoken to, answered and left', async ({
  page,
}) => {
  await openApp(page);
  await fakeOwnAgent(page);

  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Agent access', exact: true }).click();
  await settings.getByRole('radio', { name: /Your own agent/ }).click();
  await expect(settings.getByText(/keeps doing the work/)).toBeVisible();
  await settings.getByRole('button', { name: 'Use Mistral Vibe' }).click();
  await expect(settings.getByText('In use')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();

  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const { useAiStore } = await load('/src/lib/state/aiStore.ts');
    useUiStore.getState().setInspectorTab('ai');
    useAiStore.getState().setAgentMode(true);
  });
  const panel = page.locator('[data-agent-panel]');
  await expect(panel.getByText('Before you start with Mistral Vibe')).toBeVisible();
  // Opening the panel starts nothing.
  expect((await log(page)).opened).toBe(0);

  const box = panel.getByRole('textbox');
  await box.fill('Make the title clearer');
  await box.press('Enter');
  await expect(panel.getByText('New title: Supply and demand')).toBeVisible();
  await expect(panel.getByText('Mistral Vibe is waiting for your answer.')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Model' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Allow once' }).click();
  await expect(panel.getByText('Done.', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Undo these changes' })).toBeEnabled();

  await panel.getByRole('button', { name: 'Model' }).click();
  await page.getByText('Mistral Large 4').click();
  await expect(panel.getByRole('button', { name: 'Model' })).toContainText(
    'Mistral Large 4',
  );

  // Going back ends the conversation, and says so first.
  await page.keyboard.press('ControlOrMeta+,');
  await settings.getByRole('radio', { name: /NotaBene agent/ }).click();
  await expect(settings.getByText(/ends the conversation under way/)).toBeVisible();
  await settings.getByRole('button', { name: 'End it and change' }).click();
  await page.keyboard.press('Escape');
  await expect(panel.getByText('Before you start with Mistral Vibe')).toBeHidden();
  await expect(panel.getByText('New title: Supply and demand')).toBeHidden();
  expect(await log(page)).toMatchObject({ opened: 1, closed: 1 });
});
