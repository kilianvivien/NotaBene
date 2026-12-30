import {
  Archive,
  ArchiveRestore,
  Combine,
  FolderInput,
  FolderOpen,
  Headphones,
  Layers,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Share,
  Sparkles,
  Tag,
  Tags,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextPoint,
} from '@/components/glass';
import {
  APP_COMMANDS,
  archiveNotesCommand,
  restoreNotesCommand,
  runAppCommand,
  tagNotesCommand,
  trashNotesCommand,
  updateNoteCommand,
} from '@/lib/commands';
import { tagLabel } from '@/lib/notes/tagLabel';
import type { NoteSummary, Tag as NoteTag } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore } from '@/lib/state/uiStore';
import { moveItems } from './noteMenuItems';
import { commandShortcut } from './useCommandSearch';
import { hiddenInDemo } from '@/lib/platform/demo';

type SheetCommand =
  'ai.synthesize' | 'ai.flashcards' | 'ai.podcast' | 'note.export' | 'note.merge';

export function NoteContextMenu({
  note,
  ids,
  point,
  openedByKeyboard,
  onNewTag,
  onClose,
}: {
  note: NoteSummary;
  ids: string[];
  point: ContextPoint;
  openedByKeyboard: boolean;
  onNewTag(): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const courses = useLibraryStore((state) => state.courses);
  const tags = useLibraryStore((state) => state.tags);
  const notes = useLibraryStore((state) => state.notes);
  const bulk = ids.length > 1;
  const targets = new Set(ids);
  const rows = bulk ? notes.filter((row) => targets.has(row.id)) : [note];

  async function runSheet(id: SheetCommand) {
    // Study sheets read the selection but save their result into the open
    // editor. A secondary click can target a row the editor hasn't loaded.
    if (id.startsWith('ai.')) {
      const editor = useEditorStore.getState();
      if (!editor.note || !targets.has(editor.note.id)) {
        const ui = useUiStore.getState();
        ui.selectNote(note.id);
        if (bulk) ui.setMultiSelection(ids);
        await editor.openNote(note.id, { keepCurrent: true });
        if (useEditorStore.getState().note?.id !== note.id) return;
      }
    }
    await runAppCommand(id);
  }

  function sheet(id: SheetCommand, icon: LucideIcon): ContextMenuEntry {
    const command = APP_COMMANDS[id];
    return {
      id,
      label: t(command.labelKey),
      icon,
      shortcut: commandShortcut(command.accelerator) ?? undefined,
      onSelect: () => void runSheet(id),
    };
  }

  const items: ContextMenuEntry[] = [];
  if (!bulk) {
    items.push({
      id: 'open',
      label: t('noteActions.open'),
      icon: FolderOpen,
      onSelect: () => {
        useUiStore.getState().selectNote(note.id);
        void useEditorStore.getState().openNote(note.id, { keepCurrent: true });
      },
    });
  }
  if (note.trashedAt) {
    items.push({
      id: 'restore',
      label: t('noteActions.restore'),
      icon: RotateCcw,
      onSelect: () => void restoreNotesCommand(ids),
    });
  } else {
    if (!bulk) {
      items.push({
        id: 'pin',
        label: note.pinned ? t('noteActions.unpin') : t('noteActions.pin'),
        icon: note.pinned ? PinOff : Pin,
        onSelect: () => void updateNoteCommand({ noteId: note.id, pinned: !note.pinned }),
      });
    }
    // A mixed selection offers both operations. The bulk command skips
    // notes which already have the requested state.
    const counts = new Map<string, number>();
    for (const row of rows) {
      for (const id of row.tagIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const tagItem = (tag: NoteTag, mode: 'add' | 'remove') => ({
      id: `${mode}-${tag.id}`,
      label: tagLabel(tag, t).full,
      swatch: tag.color,
      onSelect: () => void tagNotesCommand(ids, tag.id, mode),
    });
    const applied = tags.filter((tag) => counts.has(tag.id));
    items.push(
      null,
      {
        id: 'move',
        label: t('noteActions.move'),
        icon: FolderInput,
        submenu: moveItems(ids, courses, t('sidebar.inbox')),
      },
      {
        id: 'tag',
        label: t('noteActions.tag'),
        icon: Tag,
        submenu: [
          {
            id: 'new-tag',
            label: t('noteActions.newTag'),
            icon: Plus,
            onSelect: onNewTag,
          },
          null,
          ...tags
            .filter((tag) => counts.get(tag.id) !== ids.length)
            .map((tag) => tagItem(tag, 'add')),
        ],
      },
    );
    if (applied.length)
      items.push({
        id: 'untag',
        label: t('noteActions.untag'),
        icon: Tags,
        submenu: applied.map((tag) => tagItem(tag, 'remove')),
      });
    items.push(
      null,
      sheet('ai.synthesize', Sparkles),
      sheet('ai.flashcards', Layers),
      sheet('ai.podcast', Headphones),
      null,
      sheet('note.export', Share),
    );
    if (bulk) items.push(sheet('note.merge', Combine));
    const archived = rows.every((row) => row.archived);
    items.push(
      null,
      {
        id: 'archive',
        label: archived ? t('noteActions.unarchive') : t('noteActions.archive'),
        icon: archived ? ArchiveRestore : Archive,
        onSelect: () => void archiveNotesCommand(ids, !archived),
      },
      {
        id: 'trash',
        label: t('noteActions.moveToTrash'),
        icon: Trash2,
        danger: true,
        onSelect: () => void trashNotesCommand(ids),
      },
    );
  }
  return (
    <ContextMenu
      point={point}
      onClose={onClose}
      openedByKeyboard={openedByKeyboard}
      header={
        bulk
          ? t('noteList.selectedCount', { count: ids.length })
          : note.title || t('noteList.untitled')
      }
      items={items.filter((item) => !item || !hiddenInDemo(item.id as SheetCommand))}
    />
  );
}
