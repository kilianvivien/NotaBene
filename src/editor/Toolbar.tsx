import type { Editor } from '@tiptap/core';
import {
  ChevronDown,
  Loader2,
  MoreHorizontal,
  Play,
  Square,
  Volume2,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { EditorCommand } from './commandBridge';
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextPoint,
} from '@/components/glass';
import { commandShortcut } from '@/app/shell/useCommandSearch';
import { APP_COMMANDS } from '@/lib/commands/appCommands';
import {
  TOOLBAR_TOOLS,
  TOOL_BY_ID,
  type ToolbarContext,
  type ToolbarTool,
} from './toolbarTools';
import { useSpeechStore } from '@/lib/state/speechStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { cn } from '@/lib/utils/cn';
import { useUiStore } from '@/lib/state/uiStore';
import { hiddenInDemo } from '@/lib/platform/demo';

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

/** The width of `.nb-rich-editor` at which `editor.css` hides every bar tool
 * but the formatting ones. Kept a little wider here, so a tool is listed in
 * the menu whenever it might be hidden from the bar — twice beats nowhere. */
const COMPACT_WIDTH = 370;

export function Toolbar({ editor, run }: ToolbarProps) {
  const { t } = useTranslation();
  // The overflow is the same menu as a right-click — one look, one keyboard
  // model, and the editor keeps its selection while it is open.
  const [more, setMore] = useState<ContextPoint | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const documentMapVisible = useUiStore((state) => state.documentMapVisible);
  const toggleDocumentMap = useUiStore((state) => state.toggleDocumentMap);
  const barIds = useSettingsStore((state) => state.settings.editorToolbar);

  useEffect(() => {
    const container = root.current?.closest('.nb-rich-editor');
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) =>
      setCompact((entry?.contentRect.width ?? Infinity) <= COMPACT_WIDTH),
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  function toggleMore() {
    if (more) {
      setMore(null);
      return;
    }
    const rect = moreButton.current?.getBoundingClientRect();
    if (rect) setMore({ x: rect.right, y: rect.bottom + 6 });
  }

  const context: ToolbarContext = { editor, run, documentMapVisible, toggleDocumentMap };
  const bar = barIds.flatMap((id) => TOOL_BY_ID.get(id) ?? []);
  const onBar = new Set(bar.map((tool) => tool.id));
  const hiddenWhenCompact = (tool: ToolbarTool) => tool.group !== 'format';

  /**
   * Grouped, not a grid of clipped words: two columns at a fixed width
   * truncated "Show document map" to "Show the ..." Grouping also gives the
   * list a shape — lists, then blocks, then things you insert, then the view
   * toggle — so the eye lands on a section rather than scanning equal rows.
   */
  const menuTools = TOOLBAR_TOOLS.filter(
    (tool) => !onBar.has(tool.id) || (compact && hiddenWhenCompact(tool)),
  );
  const moreItems: ContextMenuEntry[] = menuTools.flatMap((tool, index) => {
    const entry: ContextMenuEntry = {
      id: tool.id,
      label: tool.label(t, { documentMapVisible }),
      icon: tool.icon,
      // The document map's label already says which way it will go.
      checked: tool.group === 'view' ? undefined : tool.active?.(context),
      shortcut: tool.command
        ? commandShortcut(APP_COMMANDS[tool.command].accelerator) || undefined
        : undefined,
      onSelect: () => tool.run(context),
    };
    const previous = menuTools[index - 1];
    return previous && previous.group !== tool.group ? [null, entry] : [entry];
  });

  return (
    <div
      ref={root}
      className="nb-editor-toolbar"
      role="toolbar"
      aria-label={t('editor.toolbar')}
    >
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

      {bar.map((tool, index) => {
        const previous = bar[index - 1];
        const Icon = tool.icon;
        const compactHide = hiddenWhenCompact(tool);
        return (
          <Fragment key={tool.id}>
            {previous && previous.group !== tool.group && (
              <span
                className={cn(
                  'nb-toolbar-divider',
                  compactHide && 'nb-toolbar-compact-hide',
                )}
              />
            )}
            <ToolButton
              label={tool.label(t, { documentMapVisible })}
              active={tool.active?.(context)}
              compactHide={compactHide}
              onClick={() => tool.run(context)}
            >
              <Icon size={14} />
            </ToolButton>
          </Fragment>
        );
      })}

      {bar.length > 0 && (
        <span
          className={cn(
            'nb-toolbar-divider',
            bar.at(-1) && hiddenWhenCompact(bar.at(-1)!) && 'nb-toolbar-compact-hide',
          )}
        />
      )}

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

      {!hiddenInDemo('note.readAloud') && (
        <>
          <span className="nb-toolbar-divider" />
          <ReadAloudButton editor={editor} />
        </>
      )}

      {more &&
        // Portalled: a backdrop-filter on the toolbar would otherwise become
        // the containing block of the menu's `position: fixed`.
        createPortal(
          <ContextMenu
            point={more}
            align="end"
            dropdown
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
