import { expect, test } from '@playwright/test';
import { openApp } from './app';

test('an agent edits another paragraph while typing and Undo keeps the typed text', async ({
  page,
}) => {
  await openApp(page, 'empty');
  const target = await page.evaluate(async () => {
    const commands = '/src/lib/commands/index.ts';
    const editor = '/src/lib/state/editorStore.ts';
    const { createNoteCommand } = await import(/* @vite-ignore */ commands);
    const { useEditorStore } = await import(/* @vite-ignore */ editor);
    const result = await createNoteCommand({
      title: 'Lecture',
      doc: {
        type: 'doc',
        content: ['Original', 'Student'].map((text) => ({
          type: 'paragraph',
          content: [{ type: 'text', text }],
        })),
      },
    });
    if (!result.ok) throw new Error(result.message);
    await useEditorStore.getState().openNote(result.value.id);
    return { noteId: result.value.id, baseUpdatedAt: result.value.updatedAt };
  });
  const blocks = page.locator('.nb-prosemirror > p');
  await expect(blocks).toHaveText(['Original', 'Student']);
  await blocks.last().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' writes');
  await page.evaluate(async (target) => {
    const path = '/src/lib/mcp/toolHandlers.ts';
    const { executeToolHandler } = await import(/* @vite-ignore */ path);
    const result = await executeToolHandler(
      'update_note',
      { ...target, patches: [{ index: 0, action: 'replace', markdown: 'Revised' }] },
      { source: 'agent', agentName: 'Study partner' },
    );
    if (!result.ok) throw new Error(result.message);
  }, target);
  await expect(page.getByText('Study partner edited this note')).toBeVisible();
  await page.keyboard.type(' more');
  await expect(blocks).toHaveText(['Revised', 'Student writes more']);
  const undo = page.getByRole('button', { name: 'Undo text edit' });
  await undo.click();
  await expect(blocks).toHaveText(['Original', 'Student writes more']);
  await expect(undo).toBeHidden();
  const saved = await page.evaluate(async (id) => {
    const editor = '/src/lib/state/editorStore.ts';
    const adapters = '/src/lib/adapters/index.ts';
    const { useEditorStore } = await import(/* @vite-ignore */ editor);
    await useEditorStore.getState().flush();
    const { library } = await import(/* @vite-ignore */ adapters);
    return (await library.getNote(id)).plainText;
  }, target.noteId);
  expect(saved).toContain('Original');
  expect(saved).toContain('Student writes more');
  expect(saved).not.toContain('Revised');
});
