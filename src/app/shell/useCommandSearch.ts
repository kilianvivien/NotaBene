import { matchReason } from './matchReason';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  APP_COMMAND_IDS,
  APP_COMMANDS,
  isCommandAvailable,
  runAppCommand,
  searchNotesCommand,
  type AppCommandId,
} from '@/lib/commands';
import { library } from '@/lib/adapters';
import type { NoteSummary, Task } from '@/lib/schema';
import { openSearchHitCommand } from '@/lib/commands/pdfIndexCommands';
import { useUiStore } from '@/lib/state/uiStore';

export type CommandSearchRow =
  | {
      kind: 'note';
      pdfHit?: NoteSummary['pdfHit'];
      semanticBlock?: number;
      updatedAt?: string;
      passageText?: string;
      id: string;
      title: string;
      snippet: string;
    }
  /** The query with its typing mistakes corrected. It fills the field. */
  | { kind: 'suggestion'; id: string; query: string }
  | { kind: 'task'; id: string; title: string; snippet: string; done: boolean }
  | { kind: 'action'; id: AppCommandId; label: string; keys: string | null };

/** Tasks are the shorter, sparser index; a handful is enough to be useful
 * without pushing the notes that match off the bottom of the dropdown. */
const TASK_RESULT_LIMIT = 5;
/** Only to let a burst of keys through as one search. A question typed past
 * is dropped before it reaches the search model. */
const SEARCH_DELAY_MS = 40;

/** Tauri accelerator syntax as the symbols a Mac menu would show, with the
 * modifiers in the order macOS prints them: ⌃⌥⇧⌘, then the key. */
export function commandShortcut(accelerator: string | undefined): string | null {
  if (!accelerator) return null;
  const parts = accelerator.split('+').map((part) => part.toLowerCase());
  const key = parts.at(-1) ?? '';
  const has = (...names: string[]) =>
    parts.slice(0, -1).some((part) => names.includes(part));
  return [
    has('ctrl') ? '⌃' : '',
    has('alt', 'option') ? '⌥' : '',
    has('shift') ? '⇧' : '',
    has('cmdorctrl', 'cmd') ? '⌘' : '',
    key === 'slash' ? '/' : key === 'comma' ? ',' : key.toUpperCase(),
  ].join('');
}

/**
 * The shared search behind both ⌘K and the title-bar field. Keeping note
 * lookup, command filtering, limits, and labels here prevents the two entry
 * points from quietly becoming different products again.
 */
export function useCommandSearch(query: string, enabled = true): CommandSearchRow[] {
  const { t } = useTranslation();
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [hasText, setHasText] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [suggestion, setSuggestion] = useState<string | null>(null);

  /** Debounced, and guarded against an earlier search resolving last. */
  useEffect(() => {
    if (!enabled) return;
    setSuggestion(null);
    const term = query.trim();
    if (!term) {
      setNotes([]);
      setTasks([]);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void searchNotesCommand(
        term,
        8,
        (rows, text) => {
          if (!live) return;
          setHasText(text);
          setNotes(rows);
        },
        (suggested) => {
          if (live) setSuggestion(suggested);
        },
      ).then((result) => {
        if (live && result.ok) setNotes(result.value);
      });
      // Its own index (`tasks_fts`), so its own call. A failure here must not
      // cost the student their note results.
      void library
        .searchTasks(term, TASK_RESULT_LIMIT)
        .then((found) => {
          if (live) setTasks(found);
        })
        .catch(() => {});
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [enabled, query]);

  const actions = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return APP_COMMAND_IDS.filter(
      (id) => id !== 'app.commandPalette' && isCommandAvailable(id),
    )
      .map((id) => ({
        id,
        label: t(APP_COMMANDS[id].labelKey),
        keys: commandShortcut(APP_COMMANDS[id].accelerator),
      }))
      .filter((entry) => !term || entry.label.toLocaleLowerCase().includes(term))
      .slice(0, term ? 6 : 8);
  }, [query, t]);

  return useMemo(
    () => [
      ...notes.map((note) => ({
        kind: 'note' as const,
        id: note.id,
        title: note.title || t('noteList.untitled'),
        pdfHit: note.pdfHit,
        semanticBlock: note.semanticBlock,
        updatedAt: note.updatedAt,
        passageText: note.snippet,
        snippet: [
          hasText && t(matchReason(note)),
          note.pdfHit && t('pdf.pageShort', { page: note.pdfHit.page }),
          note.snippet,
        ]
          .filter(Boolean)
          .join(' · '),
      })),
      // After the notes, so that Return never takes it over a result.
      ...(suggestion
        ? [{ kind: 'suggestion' as const, id: suggestion, query: suggestion }]
        : []),
      ...tasks.map((task) => ({
        kind: 'task' as const,
        id: task.id,
        title: task.title,
        snippet: task.details.slice(0, 200),
        done: task.status === 'done',
      })),
      ...actions.map((entry) => ({ kind: 'action' as const, ...entry })),
    ],
    [notes, suggestion, tasks, actions, t, hasText],
  );
}

export async function chooseCommandSearchRow(
  row: Exclude<CommandSearchRow, { kind: 'suggestion' }>,
): Promise<void> {
  if (row.kind === 'note') {
    useUiStore.getState().selectNote(row.id);
    await openSearchHitCommand(row);
  } else if (row.kind === 'task') {
    useUiStore.getState().openTasksView({ taskId: row.id });
  } else {
    await runAppCommand(row.id);
  }
}
