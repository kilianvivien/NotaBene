/**
 * Every tool the note toolbar can show, in one table.
 *
 * The bar and its "…" menu are two views of this list: `settings.editorToolbar`
 * names the tools on the bar, in order, and the menu shows the rest in the
 * order written here. Settings reads the same table to let the student move
 * tools between the two, so a tool added here appears in all three places.
 */
import type { Editor } from '@tiptap/core';
import type { TFunction } from 'i18next';
import {
  Bold,
  BookA,
  BookMarked,
  BookOpen,
  CalendarDays,
  CheckSquare,
  Code2,
  Highlighter,
  Image,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTree,
  MessageSquareWarning,
  PencilRuler,
  Quote,
  Sigma,
  Strikethrough,
  Superscript,
  Table2,
  Underline,
  type LucideIcon,
} from 'lucide-react';
import type { ToolbarToolId } from '@/lib/adapters';
import type { AppCommandId } from '@/lib/commands/appCommands';
import { hiddenInDemo } from '@/lib/platform/demo';
import type { EditorCommand } from './commandBridge';

export type ToolbarGroup = 'format' | 'lists' | 'blocks' | 'insert' | 'view';

export interface ToolbarContext {
  editor: Editor;
  run(command: EditorCommand): void;
  documentMapVisible: boolean;
  toggleDocumentMap(): void;
}

export interface ToolbarTool {
  id: ToolbarToolId;
  group: ToolbarGroup;
  icon: LucideIcon;
  /** The command whose shortcut the menu shows, if the tool has one. */
  command?: AppCommandId;
  label(t: TFunction, context?: Pick<ToolbarContext, 'documentMapVisible'>): string;
  active?(context: ToolbarContext): boolean;
  run(context: ToolbarContext): void;
}

const runs =
  (command: EditorCommand) =>
  ({ run }: ToolbarContext) =>
    run(command);

const ALL_TOOLS: readonly ToolbarTool[] = [
  {
    id: 'bold',
    group: 'format',
    icon: Bold,
    command: 'format.bold',
    label: (t) => t('menu.bold'),
    active: ({ editor }) => editor.isActive('bold'),
    run: runs('bold'),
  },
  {
    id: 'italic',
    group: 'format',
    icon: Italic,
    command: 'format.italic',
    label: (t) => t('menu.italic'),
    active: ({ editor }) => editor.isActive('italic'),
    run: runs('italic'),
  },
  {
    id: 'underline',
    group: 'format',
    icon: Underline,
    command: 'format.underline',
    label: (t) => t('menu.underline'),
    active: ({ editor }) => editor.isActive('underline'),
    run: runs('underline'),
  },
  {
    id: 'strike',
    group: 'format',
    icon: Strikethrough,
    label: (t) => t('contextMenu.strike'),
    active: ({ editor }) => editor.isActive('strike'),
    run: ({ editor }) => editor.chain().focus().toggleStrike().run(),
  },
  {
    id: 'highlight',
    group: 'format',
    icon: Highlighter,
    command: 'format.highlight',
    label: (t) => t('menu.highlight'),
    active: ({ editor }) => editor.isActive('highlight'),
    run: runs('highlight'),
  },
  {
    id: 'code',
    group: 'format',
    icon: Code2,
    command: 'format.code',
    label: (t) => t('menu.code'),
    active: ({ editor }) => editor.isActive('code'),
    run: runs('code'),
  },
  {
    id: 'bulletList',
    group: 'lists',
    icon: List,
    label: (t) => t('editor.bulletList'),
    active: ({ editor }) => editor.isActive('bulletList'),
    run: ({ editor }) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    group: 'lists',
    icon: ListOrdered,
    label: (t) => t('editor.orderedList'),
    active: ({ editor }) => editor.isActive('orderedList'),
    run: ({ editor }) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: 'taskList',
    group: 'lists',
    icon: CheckSquare,
    label: (t) => t('editor.taskList'),
    active: ({ editor }) => editor.isActive('taskList'),
    run: ({ editor }) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'quote',
    group: 'blocks',
    icon: Quote,
    label: (t) => t('editor.quote'),
    active: ({ editor }) => editor.isActive('blockquote'),
    run: ({ editor }) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'callout',
    group: 'blocks',
    icon: MessageSquareWarning,
    command: 'insert.callout',
    label: (t) => t('menu.callout'),
    run: runs('callout'),
  },
  {
    id: 'math',
    group: 'blocks',
    icon: Sigma,
    command: 'insert.math',
    label: (t) => t('menu.math'),
    run: runs('math'),
  },
  {
    id: 'table',
    group: 'blocks',
    icon: Table2,
    command: 'insert.table',
    label: (t) => t('menu.table'),
    run: runs('table'),
  },
  {
    id: 'link',
    group: 'insert',
    icon: Link2,
    command: 'insert.link',
    label: (t) => t('menu.link'),
    active: ({ editor }) => editor.isActive('link'),
    run: runs('link'),
  },
  {
    id: 'date',
    group: 'insert',
    icon: CalendarDays,
    command: 'insert.date',
    label: (t) => t('menu.date'),
    run: runs('date'),
  },
  {
    id: 'wikipedia',
    group: 'insert',
    icon: BookOpen,
    command: 'insert.wikipedia',
    label: (t) => t('wikipedia.menu'),
    run: runs('wikipedia'),
  },
  {
    id: 'define',
    group: 'insert',
    icon: BookA,
    command: 'ai.define',
    label: (t) => t('define.menu'),
    run: runs('define'),
  },
  {
    id: 'image',
    group: 'insert',
    icon: Image,
    command: 'insert.image',
    label: (t) => t('menu.image'),
    run: runs('image'),
  },
  {
    id: 'drawing',
    group: 'insert',
    icon: PencilRuler,
    command: 'insert.drawing',
    label: (t) => t('menu.drawing'),
    run: runs('drawing'),
  },
  {
    id: 'footnote',
    group: 'insert',
    icon: Superscript,
    command: 'insert.footnote',
    label: (t) => t('longForm.footnote'),
    run: runs('footnote'),
  },
  {
    id: 'endnote',
    group: 'insert',
    icon: BookMarked,
    command: 'insert.endnote',
    label: (t) => t('longForm.endnote'),
    run: runs('endnote'),
  },
  {
    id: 'documentMap',
    group: 'view',
    icon: ListTree,
    command: 'view.documentMap',
    // Settings names the tool, not its current state.
    label: (t, context) =>
      context === undefined
        ? t('settings.toolbarDocumentMap')
        : t(
            context.documentMapVisible
              ? 'longForm.hideDocumentMap'
              : 'longForm.showDocumentMap',
          ),
    active: ({ documentMapVisible }) => documentMapVisible,
    run: ({ toggleDocumentMap }) => toggleDocumentMap(),
  },
];

export const TOOLBAR_TOOLS: readonly ToolbarTool[] = ALL_TOOLS.filter(
  (tool) => !tool.command || !hiddenInDemo(tool.command),
);

export const TOOL_BY_ID = new Map(TOOLBAR_TOOLS.map((tool) => [tool.id, tool]));
