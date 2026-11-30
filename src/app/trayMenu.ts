/**
 * The menu-bar icon's menu, described in terms of the command table.
 *
 * Quick actions only: what a student reaches for without switching to the
 * window first. Every item is an `AppCommandId` and runs exactly what the menu
 * bar's item runs; the shell brings the window forward before it does.
 */
import type { MenuNode } from '@/lib/adapters';
import { APP_COMMANDS, isCommandAvailable, type AppCommandId } from '@/lib/commands';

type Translate = (key: string) => string;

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

function command(id: AppCommandId, t: Translate): MenuNode {
  const entry = APP_COMMANDS[id];
  return {
    kind: 'item',
    id,
    label: t(TRAY_LABELS[id] ?? entry.labelKey),
    accelerator: SYSTEM_WIDE.has(id) ? entry.accelerator : undefined,
    enabled: isCommandAvailable(id),
  };
}

const separator: MenuNode = { kind: 'separator' };

export function buildTrayMenu(t: Translate): MenuNode[] {
  const appName = t('app.name');
  return [
    { kind: 'predefined', role: 'showWindow', label: `${t('tray.open')} ${appName}` },
    separator,
    command('note.quick', t),
    command('note.new', t),
    command('task.new', t),
    separator,
    command('lecture.start', t),
    command('recording.toggle', t),
    separator,
    command('ai.ask', t),
    command('ai.agent', t),
    separator,
    { kind: 'predefined', role: 'quit', label: `${t('menu.quit')} ${appName}` },
  ];
}
