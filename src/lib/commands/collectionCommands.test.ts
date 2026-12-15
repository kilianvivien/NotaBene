import { beforeEach, expect, it } from 'vitest';
import { library } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { emptyDoc } from '@/lib/schema';
import { saveSearchCommand, saveTemplateCommand } from './collectionCommands';

beforeEach(() => memoryLibraryAdapter.reset());

it('saves and updates a search under the same id', async () => {
  const first = await saveSearchCommand({ name: '  Revision ', query: 'tag:exam' });
  if (!first.ok) throw new Error(first.message);
  expect(first.value.name).toBe('Revision');
  const second = await saveSearchCommand({
    id: first.value.id,
    name: 'Review',
    query: 'tag:oral',
  });
  if (!second.ok) throw new Error(second.message);
  expect(await library.listSavedSearches()).toEqual([second.value]);
});

it('applies template defaults and rejects an invalid edit before storage', async () => {
  const doc = emptyDoc();
  const first = await saveTemplateCommand({ name: ' Outline ', doc });
  if (!first.ok) throw new Error(first.message);
  expect(first.value).toMatchObject({
    name: 'Outline',
    courseId: null,
    titlePattern: '',
    tagIds: [],
    doc,
  });
  expect((await saveTemplateCommand({ ...first.value, tagIds: [''] })).ok).toBe(false);
  expect(await library.listTemplates()).toEqual([first.value]);
});
