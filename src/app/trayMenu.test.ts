import { describe, expect, it } from 'vitest';
import { APP_COMMAND_IDS, APP_COMMANDS } from '@/lib/commands';
import type { MenuNode } from '@/lib/adapters';
import en from '@/locales/en/common.json';
import fr from '@/locales/fr/common.json';
import { buildTrayMenu } from './trayMenu';

const items = (nodes: MenuNode[]) =>
  nodes.flatMap((node) => (node.kind === 'item' ? [node] : []));

function translated(locale: Record<string, unknown>, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (value, part) => (value as Record<string, unknown> | undefined)?.[part],
      locale,
    );
}

describe('the menu-bar icon menu', () => {
  it('names only ids the command router knows', () => {
    for (const item of items(buildTrayMenu((key) => key))) {
      expect(APP_COMMAND_IDS).toContain(item.id);
    }
  });

  it('opens with the window and ends with Quit', () => {
    const menu = buildTrayMenu((key) => key);
    expect(menu[0]).toMatchObject({ kind: 'predefined', role: 'showWindow' });
    expect(menu.at(-1)).toMatchObject({ kind: 'predefined', role: 'quit' });
  });

  it('is one flat list, with no submenus to dig through', () => {
    for (const node of buildTrayMenu((key) => key)) {
      expect(node.kind).not.toBe('submenu');
    }
  });

  // A window shortcut shown in a menu outside the window would not work there.
  it('shows only the shortcut that works from anywhere', () => {
    for (const item of items(buildTrayMenu((key) => key))) {
      if (item.id === 'note.quick') {
        expect(item.accelerator).toBe(APP_COMMANDS['note.quick'].accelerator);
      } else {
        expect(item.accelerator, item.id).toBeUndefined();
      }
    }
  });

  it('has every label in both languages', () => {
    const keys: string[] = [];
    buildTrayMenu((key) => {
      keys.push(key);
      return key;
    });
    for (const key of keys) {
      expect(translated(en, key), `en ${key}`).toEqual(expect.any(String));
      expect(translated(fr, key), `fr ${key}`).toEqual(expect.any(String));
    }
  });

  it('says Stop while something records, rather than offering a toggle', () => {
    const recording = items(
      buildTrayMenu(
        (key, options) => (options?.title ? `${key}:${options.title}` : key),
        {
          recording: 'recording',
          dictating: false,
          recordingTitle: 'Droit civil',
        },
      ),
    );
    expect(recording.find((item) => item.id === 'recording.toggle')?.label).toBe(
      'tray.stopRecordingIn:Droit civil',
    );
    expect(recording.some((item) => item.id === 'recording.dictation')).toBe(false);

    const dictating = items(
      buildTrayMenu((key) => key, { recording: 'idle', dictating: true }),
    );
    expect(dictating.find((item) => item.id === 'recording.dictation')?.label).toBe(
      'tray.stopDictation',
    );
    expect(dictating.some((item) => item.id === 'recording.toggle')).toBe(false);
  });

  it('offers recording and live dictation side by side when idle', () => {
    const idle = items(buildTrayMenu((key) => key));
    expect(idle.find((item) => item.id === 'recording.toggle')?.label).toBe(
      'tray.startRecording',
    );
    expect(idle.find((item) => item.id === 'recording.dictation')?.label).toBe(
      'tray.startDictation',
    );
  });
});
