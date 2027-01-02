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

const openAgentPanel = (page: import('@playwright/test').Page) =>
  page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { useUiStore } = await load('/src/lib/state/uiStore.ts');
    const { useAiStore } = await load('/src/lib/state/aiStore.ts');
    useUiStore.getState().setInspectorTab('ai');
    useAiStore.getState().setAgentMode(true);
  });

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

  await openAgentPanel(page);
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

  // A new one keeps the last, which can be read again without starting it.
  await panel.getByRole('button', { name: 'New conversation' }).click();
  await expect(panel.getByText('Before you start with Mistral Vibe')).toBeVisible();
  await panel.getByRole('button', { name: 'Conversations' }).click();
  await panel.getByRole('button', { name: /^Make the title clearer/ }).click();
  await expect(panel.getByText('New title: Supply and demand')).toBeVisible();
  expect(await log(page)).toMatchObject({ opened: 1, closed: 1 });

  await page.keyboard.press('ControlOrMeta+,');
  await expect(settings.getByText(/1 saved conversation/)).toBeVisible();
  await settings.getByRole('button', { name: 'Delete all…' }).click();
  await settings.getByRole('button', { name: 'Delete all', exact: true }).click();
  await expect(settings.getByText(/1 saved conversation/)).toBeHidden();
  await settings.getByRole('radio', { name: /NotaBene agent/ }).click();
  await page.keyboard.press('Escape');
  await expect(panel.getByText('Before you start with Mistral Vibe')).toBeHidden();
  await expect(panel.getByText('New title: Supply and demand')).toBeHidden();
});

test('Codex can be chosen, and says first what it does without asking', async ({
  page,
}) => {
  await openApp(page);
  await fakeOwnAgent(page);
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Agent access', exact: true }).click();
  await settings.getByRole('radio', { name: /Your own agent/ }).click();
  await settings.getByRole('button', { name: 'Use Codex' }).click();
  await expect(settings.getByText('In use')).toBeVisible();
  await page.keyboard.press('Escape');

  await openAgentPanel(page);
  const panel = page.locator('[data-agent-panel]');
  await expect(panel.getByText('Before you start with Codex')).toBeVisible();
  await expect(panel.getByText(/read any file on this Mac without asking/)).toBeVisible();
  await panel.getByRole('textbox').fill('Make the title clearer');
  await panel.getByRole('textbox').press('Enter');
  await expect(panel.getByText('Codex is waiting for your answer.')).toBeVisible();
});

test('Antigravity can be chosen, and says that nobody has tried it here', async ({
  page,
}) => {
  await openApp(page);
  await fakeOwnAgent(page);
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Agent access', exact: true }).click();
  await settings.getByRole('radio', { name: /Your own agent/ }).click();
  await expect(settings.getByText(/Nobody has tried Antigravity/)).toHaveCount(1);
  await expect(settings.getByText(/Nobody has tried/)).toHaveCount(1);
  await settings.getByRole('button', { name: 'Use Antigravity' }).click();
  await page.keyboard.press('Escape');

  await openAgentPanel(page);
  const panel = page.locator('[data-agent-panel]');
  await expect(panel.getByText('Before you start with Antigravity')).toBeVisible();
  await expect(panel.getByText(/Nobody has tried Antigravity/)).toBeVisible();
});
