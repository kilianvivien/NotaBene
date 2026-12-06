import { beforeEach, describe, expect, it } from 'vitest';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { createNoteCommand, trashNoteCommand } from '@/lib/commands';
import { useEditorStore } from './editorStore';
import { useUiStore } from './uiStore';
import { rememberOpenNote, restoreLastOpenNote } from './lastOpenNote';

async function quit() {
  useEditorStore.setState({ note: null });
  useUiStore.getState().selectNote(null);
}

describe('the note open at the last quit', () => {
  beforeEach(async () => {
    memoryLibraryAdapter.reset();
    localStorage.clear();
    await quit();
  });

  it('is open again at launch', async () => {
    const stop = rememberOpenNote();
    const created = await createNoteCommand({ title: 'Thermodynamics' });
    if (!created.ok) throw new Error(created.message);
    await useEditorStore.getState().openNote(created.value.id);
    stop();
    await quit();

    expect(await restoreLastOpenNote()).toBe(true);
    expect(useEditorStore.getState().note?.id).toBe(created.value.id);
    expect(useUiStore.getState().selectedNoteId).toBe(created.value.id);
  });

  it('is forgotten once it is in Trash, and never replaces a note already open', async () => {
    const stop = rememberOpenNote();
    const first = await createNoteCommand({ title: 'First' });
    const second = await createNoteCommand({ title: 'Second' });
    if (!first.ok || !second.ok) throw new Error('setup');
    await useEditorStore.getState().openNote(first.value.id);
    stop();
    await useEditorStore.getState().openNote(second.value.id);
    expect(await restoreLastOpenNote()).toBe(false);
    expect(useEditorStore.getState().note?.id).toBe(second.value.id);

    await quit();
    await trashNoteCommand(first.value.id);
    expect(await restoreLastOpenNote()).toBe(false);
    expect(localStorage.getItem('notabene.lastOpenNote')).toBeNull();
  });
});
