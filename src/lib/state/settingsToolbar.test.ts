import { describe, expect, it } from 'vitest';
import { DEFAULT_TOOLBAR } from '@/lib/adapters';
import { migrateSettings, normalizeToolbar } from './settingsStore';

describe('the note toolbar setting', () => {
  it('starts as the toolbar NotaBene shipped with', () => {
    expect(migrateSettings({}).editorToolbar).toEqual([...DEFAULT_TOOLBAR]);
    expect(DEFAULT_TOOLBAR).toEqual([
      'bold',
      'italic',
      'underline',
      'highlight',
      'bulletList',
      'taskList',
    ]);
  });

  it('keeps the stored order, drops unknown tools and duplicates', () => {
    expect(normalizeToolbar(['table', 'bold', 'laser', 'table', 42])).toEqual([
      'table',
      'bold',
    ]);
  });

  it('treats an empty bar as a choice and garbage as the default', () => {
    expect(normalizeToolbar([])).toEqual([]);
    expect(normalizeToolbar('bold')).toEqual([...DEFAULT_TOOLBAR]);
  });
});
