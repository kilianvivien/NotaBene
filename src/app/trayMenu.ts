/**
 * The menu-bar icon's menu, described in terms of the command table.
 *
 * Quick actions only: what a student reaches for without switching to the
 * window first. Every item is an `AppCommandId` and runs exactly what the menu
 * bar's item runs; the shell brings the window forward before it does.
 */
import type { MenuNode } from '@/lib/adapters';
import { APP_COMMANDS, isCommandAvailable, type AppCommandId } from '@/lib/commands';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** What the microphone is doing, so the menu can say "Stop" rather than offer
 * a toggle whose name has to cover both directions. */
export interface TrayState {
  recording: 'idle' | 'busy' | 'recording';
  dictating: boolean;
  /** The note being recorded, named on the Stop item. */
  recordingTitle?: string;
}

const IDLE_TRAY: TrayState = { recording: 'idle', dictating: false };

/** The one shortcut that works from anywhere, so the only one worth showing
 * here. The rest are window shortcuts, which a menu outside the window would
 * advertise wrongly. */
const SYSTEM_WIDE: ReadonlySet<AppCommandId> = new Set(['note.quick']);

/** "Ask" and "Agent" name a panel inside the window; out here, the item has
 * to say what it does. Same command, longer name. */
const TRAY_LABELS: Partial<Record<AppCommandId, string>> = {
  'ai.ask': 'tray.ask',
  'ai.agent': 'tray.agent',
};

function command(id: AppCommandId, t: Translate, label?: string): MenuNode {
  const entry = APP_COMMANDS[id];
  return {
    kind: 'item',
    id,
    label: label ?? t(TRAY_LABELS[id] ?? entry.labelKey),
    accelerator: SYSTEM_WIDE.has(id) ? entry.accelerator : undefined,
    enabled: isCommandAvailable(id),
  };
}

function microphone(t: Translate, state: TrayState): MenuNode[] {
  if (state.dictating)
    return [command('recording.dictation', t, t('tray.stopDictation'))];
  if (state.recording === 'recording')
    return [
      command(
        'recording.toggle',
        t,
        state.recordingTitle
          ? t('tray.stopRecordingIn', { title: state.recordingTitle })
          : t('tray.stopRecording'),
      ),
    ];
  const idle = state.recording === 'idle';
  const disable = (node: MenuNode): MenuNode =>
    node.kind === 'item' && !idle ? { ...node, enabled: false } : node;
  return [
    command('lecture.start', t),
    disable(command('recording.toggle', t, t('tray.startRecording'))),
    disable(command('recording.dictation', t, t('tray.startDictation'))),
  ];
}

const separator: MenuNode = { kind: 'separator' };

export function buildTrayMenu(t: Translate, state: TrayState = IDLE_TRAY): MenuNode[] {
  const appName = t('app.name');
  return [
    { kind: 'predefined', role: 'showWindow', label: `${t('tray.open')} ${appName}` },
    separator,
    command('note.quick', t),
    command('note.new', t),
    command('task.new', t),
    separator,
    ...microphone(t, state),
    separator,
    command('ai.ask', t),
    command('ai.agent', t),
    separator,
    { kind: 'predefined', role: 'quit', label: `${t('menu.quit')} ${appName}` },
  ];
}
