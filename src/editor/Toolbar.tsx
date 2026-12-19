import type { Editor } from '@tiptap/core';
import {
  Bold,
  BookA,
  BookMarked,
  BookOpen,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  Code2,
  Highlighter,
  Image,
  Italic,
  Link2,
  List,
  ListTree,
  ListOrdered,
  Loader2,
  MessageSquareWarning,
  MoreHorizontal,
  PencilRuler,
  Play,
  Quote,
  Sigma,
  Square,
  Table2,
  Underline as UnderlineIcon,
  Volume2,
  Superscript,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { EditorCommand } from './commandBridge';
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextPoint,
} from '@/components/glass';
import { commandShortcut } from '@/app/shell/useCommandSearch';
import { APP_COMMANDS, type AppCommandId } from '@/lib/commands/appCommands';
import { useSpeechStore } from '@/lib/state/speechStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { cn } from '@/lib/utils/cn';
import { useUiStore } from '@/lib/state/uiStore';

interface ToolbarProps {
  editor: Editor;
  run(command: EditorCommand): void;
}

function ToolButton({
  label,
  active,
  compactHide,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  compactHide?: boolean;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'nb-editor-tool',
        compactHide && 'nb-toolbar-compact-hide',
        active && 'is-active',
      )}
    >
      {children}
    </button>
  );
}

/**
 * Read this note aloud.
 *
 * Deliberately not behind the AI panel: no provider writes a script, nothing
 * leaves the machine, and the thing spoken is the note as written. It reads the
 * selection when there is one, which is how you check a paragraph you have just
 * rewritten without listening to the twelve before it.
 */
function ReadAloudButton({ editor }: { editor: Editor }) {
  const { t } = useTranslation();
  const speech = useSettingsStore((state) => state.settings.speech);
  const status = useSpeechStore((state) => state.status);
  const phase = useSpeechStore((state) => state.phase);
  const done = useSpeechStore((state) => state.done);
  const total = useSpeechStore((state) => state.total);
  const error = useSpeechStore((state) => state.error);
  const speak = useSpeechStore((state) => state.speak);
  const stop = useSpeechStore((state) => state.stop);
  const toggle = useSpeechStore((state) => state.toggle);
  const voiceId = speech.voicesByEngine[speech.engineId] ?? '';

  const idle = status === 'idle';
  const label = idle
    ? t('editor.readAloud')
    : status === 'paused'
      ? t('editor.resumeReading')
      : t('editor.stopReading');

  return (
    <>
      <ToolButton
        label={label}
        active={!idle}
        onClick={() => {
          if (status === 'paused') return toggle();
          if (!idle) return stop();
          const { from, to } = editor.state.selection;
          const text =
            from === to
              ? editor.state.doc.textBetween(
                  0,
                  editor.state.doc.content.size,
                  '\n\n',
                  ' ',
                )
              : editor.state.doc.textBetween(from, to, '\n\n', ' ');
          void speak(text, voiceId);
        }}
      >
        {status === 'preparing' ? (
          <Loader2 size={14} className="animate-spin" />
        ) : status === 'playing' ? (
          <Square size={13} />
        ) : status === 'paused' ? (
          <Play size={14} />
        ) : (
          <Volume2 size={14} />
        )}
      </ToolButton>
      {status === 'preparing' && phase && (
        <span className="nb-speech-status text-nb-text-3" aria-live="polite">
          {t(`editor.speech_${phase}`)}
        </span>
      )}
      {!idle && total > 0 && (
        <span className="nb-tool-text tabular-nums text-nb-text-3" aria-live="polite">
          {done}/{total}
        </span>
      )}
      {idle && error && (
        // Visible, not just announced: a failed reading otherwise looks
        // identical to a reading that never started, and the user is left
        // pressing a button that appears to do nothing.
        <span
          className="nb-tool-text max-w-[22ch] truncate text-[var(--nb-danger)]"
          role="alert"
          title={error}
        >
          {error}
        </span>
      )}
    </>
  );
}

export function Toolbar({ editor, run }: ToolbarProps) {
  const { t } = useTranslation();
  // The overflow is the same menu as a right-click — one look, one keyboard
  // model, and the editor keeps its selection while it is open.
  const [more, setMore] = useState<ContextPoint | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const documentMapVisible = useUiStore((state) => state.documentMapVisible);
  const toggleDocumentMap = useUiStore((state) => state.toggleDocumentMap);

  function toggleMore() {
    if (more) {
      setMore(null);
      return;
    }
    const rect = moreButton.current?.getBoundingClientRect();
    if (rect) setMore({ x: rect.right, y: rect.bottom + 6 });
  }

  const shortcut = (id: AppCommandId) =>
    commandShortcut(APP_COMMANDS[id].accelerator) || undefined;
  const item = (
    id: string,
    label: string,
    icon: typeof List,
    onSelect: () => void,
    options: { command?: AppCommandId; checked?: boolean } = {},
  ): ContextMenuEntry => ({
    id,
    label,
    icon,
    onSelect,
    checked: options.checked,
    shortcut: options.command ? shortcut(options.command) : undefined,
  });

  /**
   * Grouped, not a grid of clipped words: two columns at a fixed width
   * truncated "Show document map" to "Show the ..." Grouping also gives the
   * list a shape — lists, then blocks, then things you insert, then the view
   * toggle — so the eye lands on a section rather than scanning equal rows.
   */
  const moreItems: ContextMenuEntry[] = [
    item(
      'bulletList',
      t('editor.bulletList'),
      List,
      () => editor.chain().focus().toggleBulletList().run(),
      { checked: editor.isActive('bulletList') },
    ),
    item(
      'orderedList',
      t('editor.orderedList'),
      ListOrdered,
      () => editor.chain().focus().toggleOrderedList().run(),
      { checked: editor.isActive('orderedList') },
    ),
    item(
      'taskList',
      t('editor.taskList'),
      CheckSquare,
      () => editor.chain().focus().toggleTaskList().run(),
      { checked: editor.isActive('taskList') },
    ),
    null,
    item(
      'quote',
      t('editor.quote'),
      Quote,
      () => editor.chain().focus().toggleBlockquote().run(),
      { checked: editor.isActive('blockquote') },
    ),
    item('callout', t('menu.callout'), MessageSquareWarning, () => run('callout'), {
      command: 'insert.callout',
    }),
    item('code', t('menu.code'), Code2, () => run('code'), {
      command: 'format.code',
      checked: editor.isActive('code'),
    }),
    item('math', t('menu.math'), Sigma, () => run('math'), { command: 'insert.math' }),
    item('table', t('menu.table'), Table2, () => run('table'), {
      command: 'insert.table',
    }),
    null,
    item('link', t('menu.link'), Link2, () => run('link'), {
      command: 'insert.link',
      checked: editor.isActive('link'),
    }),
    item('date', t('menu.date'), CalendarDays, () => run('date'), {
      command: 'insert.date',
    }),
    item('wikipedia', t('wikipedia.menu'), BookOpen, () => run('wikipedia'), {
      command: 'insert.wikipedia',
    }),
    item('define', t('define.menu'), BookA, () => run('define'), {
      command: 'ai.define',
    }),
    item('image', t('menu.image'), Image, () => run('image'), {
      command: 'insert.image',
    }),
    item('drawing', t('menu.drawing'), PencilRuler, () => run('drawing'), {
      command: 'insert.drawing',
    }),
    item('footnote', t('longForm.footnote'), Superscript, () => run('footnote'), {
      command: 'insert.footnote',
    }),
    item('endnote', t('longForm.endnote'), BookMarked, () => run('endnote'), {
      command: 'insert.endnote',
    }),
    null,
    item(
      'documentMap',
      t(documentMapVisible ? 'longForm.hideDocumentMap' : 'longForm.showDocumentMap'),
      ListTree,
      toggleDocumentMap,
      { command: 'view.documentMap' },
    ),
  ];

  return (
    <div className="nb-editor-toolbar" role="toolbar" aria-label={t('editor.toolbar')}>
      <label className="nb-block-select">
        <span className="sr-only">{t('editor.blockStyle')}</span>
        <select
          aria-label={t('editor.blockStyle')}
          value={
            editor.isActive('heading', { level: 1 })
              ? 'h1'
              : editor.isActive('heading', { level: 2 })
                ? 'h2'
                : editor.isActive('heading', { level: 3 })
                  ? 'h3'
                  : 'paragraph'
          }
          onChange={(event) => {
            const value = event.target.value;
            if (value === 'paragraph') editor.chain().focus().setParagraph().run();
            else
              editor
                .chain()
                .focus()
                .toggleHeading({ level: Number(value.slice(1)) as 1 | 2 | 3 })
                .run();
          }}
        >
          <option value="paragraph">{t('editor.paragraph')}</option>
          <option value="h1">{t('editor.heading', { level: 1 })}</option>
          <option value="h2">{t('editor.heading', { level: 2 })}</option>
          <option value="h3">{t('editor.heading', { level: 3 })}</option>
        </select>
        <ChevronDown size={12} aria-hidden />
      </label>

      <span className="nb-toolbar-divider" />

      <ToolButton
        label={t('menu.bold')}
        active={editor.isActive('bold')}
        onClick={() => run('bold')}
      >
        <Bold size={14} />
      </ToolButton>
      <ToolButton
        label={t('menu.italic')}
        active={editor.isActive('italic')}
        onClick={() => run('italic')}
      >
        <Italic size={14} />
      </ToolButton>
      <ToolButton
        label={t('menu.underline')}
        active={editor.isActive('underline')}
        onClick={() => run('underline')}
      >
        <UnderlineIcon size={14} />
      </ToolButton>
      <ToolButton
        label={t('menu.highlight')}
        active={editor.isActive('highlight')}
        onClick={() => run('highlight')}
      >
        <Highlighter size={14} />
      </ToolButton>

      <span className="nb-toolbar-divider nb-toolbar-compact-hide" />

      <ToolButton
        label={t('editor.bulletList')}
        active={editor.isActive('bulletList')}
        compactHide
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List size={14} />
      </ToolButton>
      <ToolButton
        label={t('editor.taskList')}
        active={editor.isActive('taskList')}
        compactHide
        onClick={() => editor.chain().focus().toggleTaskList().run()}
      >
        <CheckSquare size={14} />
      </ToolButton>

      <span className="nb-toolbar-divider nb-toolbar-compact-hide" />

      <button
        type="button"
        title={t('editor.moreFormatting')}
        aria-label={t('editor.moreFormatting')}
        aria-haspopup="menu"
        aria-expanded={more !== null}
        ref={moreButton}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggleMore}
        className={cn('nb-editor-tool', more && 'is-active')}
      >
        <MoreHorizontal size={15} />
      </button>

      <span className="nb-toolbar-divider" />

      <ReadAloudButton editor={editor} />

      {more &&
        // Portalled: a backdrop-filter on the toolbar would otherwise become
        // the containing block of the menu's `position: fixed`.
        createPortal(
          <ContextMenu
            point={more}
            align="end"
            items={moreItems}
            // Also swallows the click that dismisses it, so a second click on
            // the button closes the menu rather than reopening it.
            retainFocus
            onClose={() => setMore(null)}
          />,
          document.body,
        )}

      {/* Table controls are not here: they live in `TableControls`, pinned to
          the table itself, because a control that acts on a cell belongs
          beside that cell and not in a strip across the top of the note. */}
    </div>
  );
}
