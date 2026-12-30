/** The web demo: its wording, its sample library, and what it leaves out. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import commonEn from '@/locales/en/common.json';
import commonFr from '@/locales/fr/common.json';
import demoEn from '@/locales/en/demo.json';
import demoFr from '@/locales/fr/demo.json';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { resetMemorySettings } from '@/lib/adapters/settings/memorySettingsAdapter';
import { DEFAULT_SETTINGS } from '@/lib/adapters';
import { seedDemoLibraryCommand } from '@/lib/commands/demoCommands';
import i18n from '@/lib/i18n';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { demoLibrary as en } from './en';
import { demoLibrary as fr } from './fr';

function keys(value: object, prefix = ''): string[] {
  return Object.entries(value).flatMap(([key, entry]) =>
    typeof entry === 'string' ? [prefix + key] : keys(entry, `${prefix}${key}.`),
  );
}

describe('demo wording', () => {
  it('covers the same keys in both languages', () => {
    expect(keys(demoFr).sort()).toEqual(keys(demoEn).sort());
  });

  it('replaces only strings the app has', () => {
    const replaced = keys(demoEn).filter((key) => !key.startsWith('demo.'));
    expect(keys(commonEn)).toEqual(expect.arrayContaining(replaced));
    expect(keys(commonFr)).toEqual(expect.arrayContaining(replaced));
  });

  it('never claims notes are on this Mac', () => {
    expect(JSON.stringify([demoEn, demoFr])).not.toMatch(/this Mac|ce Mac/i);
  });
});

describe.each([
  ['en', en],
  ['fr', fr],
])('sample library (%s)', (locale, sample) => {
  beforeEach(async () => {
    memoryLibraryAdapter.reset();
    resetMemorySettings();
    useSettingsStore.setState({ settings: DEFAULT_SETTINGS, loaded: true });
    await i18n.changeLanguage(locale);
    return () => i18n.changeLanguage('en');
  });

  it('has the same shape in both languages', () => {
    const shape = (library: typeof en) => [
      library.notes.map(({ id, course, daysAgo, tags }) => [
        id,
        course,
        daysAgo,
        tags?.length,
      ]),
      library.tasks.map(({ title: _title, ...task }) => task),
    ];
    expect(shape(sample)).toEqual(shape(en));
  });

  it('names every linked note by its own title', () => {
    const titles = new Map(sample.notes.map((note) => [note.id, note.title]));
    for (const note of sample.notes) {
      for (const [, title, id] of note.markdown.matchAll(
        /\[\[([^|\]]+)\|([^\]]+)\]\]/g,
      )) {
        expect(titles.get(id!)).toBe(title);
      }
    }
  });

  it('seeds courses, linked notes and tasks', async () => {
    const result = await seedDemoLibraryCommand();
    expect(result).toEqual({ ok: true, value: 'demo-start' });
    expect(await memoryLibraryAdapter.listCourses()).toHaveLength(3);
    const notes = await memoryLibraryAdapter.queryNotes({ scope: 'live' });
    expect(notes).toHaveLength(sample.notes.length);
    expect(notes.find((note) => note.id === 'demo-start')?.pinned).toBe(true);
    const links = await memoryLibraryAdapter.listBacklinks('demo-damped');
    expect(links.length).toBeGreaterThanOrEqual(3);
    const tasks = await memoryLibraryAdapter.listTasks({});
    expect(tasks.filter((task) => task.status === 'done')).toHaveLength(1);
    expect(useSettingsStore.getState().settings.onboardingCompleted).toBe(true);
  });
});

describe('what the demo leaves out', () => {
  it('offers everything in a normal build', async () => {
    const { isCommandAvailable } = await import('@/lib/commands');
    expect(isCommandAvailable('ai.ask')).toBe(true);
    expect(isCommandAvailable('backup.create')).toBe(true);
  });

  it('refuses AI and desktop commands, and hides their settings', async () => {
    vi.resetModules();
    vi.stubGlobal('__DEMO__', true);
    localStorage.setItem('notabene.completion-learned.v1', '{}');
    try {
      const { isCommandAvailable, runAppCommand } = await import('@/lib/commands');
      expect(isCommandAvailable('note.new')).toBe(true);
      expect(isCommandAvailable('ai.ask')).toBe(false);
      expect(isCommandAvailable('recording.toggle')).toBe(false);
      expect((await runAppCommand('ai.ask')).ok).toBe(false);
      const { SETTINGS_PANES } = await import('@/app/settings/settingsIndex');
      expect(SETTINGS_PANES.map((pane) => pane.id)).toEqual([
        'general',
        'appearance',
        'editor',
        'completion',
        'abbreviations',
        'graph',
        'about',
      ]);
      // An earlier visit is gone before anything reads it.
      expect(localStorage.getItem('notabene.completion-learned.v1')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
