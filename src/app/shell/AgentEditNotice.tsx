import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { undoAgentTextCommand } from '@/lib/commands/noteCommands';
import type { AgentChange } from '@/lib/notes/agentChange';
import { useEditorStore } from '@/lib/state/editorStore';

export function AgentEditNotice({
  change,
  page,
  readOnly,
}: {
  change: AgentChange;
  page: RefObject<HTMLDivElement | null>;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<'ready' | 'busy' | 'failed'>('ready');
  // Paint after TipTap has taken the external transaction. Never add marks
  // to the document, and wait for a hidden window to become visible.
  useEffect(() => {
    let frame = 0;
    const animations: Animation[] = [];
    const paint = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', paint);
      frame = requestAnimationFrame(() => {
        const root = page.current?.querySelector('.nb-prosemirror');
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const highlight = (element: Element | null | undefined) => {
          if (!element?.animate) return;
          const color = 'var(--nb-accent-soft)';
          animations.push(
            element.animate(
              [
                { backgroundColor: color },
                { backgroundColor: color, offset: 0.6 },
                { backgroundColor: reduced ? color : 'transparent' },
              ],
              3200,
            ),
          );
        };
        if (change.before.title !== change.after.title)
          highlight(page.current?.querySelector('textarea'));
        // A whole-document rewrite can involve thousands of blocks.
        if (change.blocks.length > 100) highlight(root);
        else for (const i of change.blocks) highlight(root?.children.item(i));
      });
    };
    document.addEventListener('visibilitychange', paint);
    paint();
    return () => {
      document.removeEventListener('visibilitychange', paint);
      cancelAnimationFrame(frame);
      animations.forEach((animation) => animation.cancel());
    };
  }, [change, page]);
  const undo = async () => {
    setStatus('busy');
    try {
      if (!(await undoAgentTextCommand(change))) setStatus('failed');
    } catch {
      setStatus('failed');
    }
  };
  return (
    <div
      className="absolute inset-x-0 bottom-4 z-10 mx-auto flex w-fit max-w-[95%] items-center gap-3 rounded-2xl bg-[var(--nb-surface)] px-3 py-2 text-[12px] text-nb-text shadow-md ring-1 ring-[var(--nb-divider)]"
      onMouseDown={(event) => event.preventDefault()}
    >
      <span role="status" className="min-w-0 break-words">
        {status === 'failed'
          ? t('editor.agentUndoFailed')
          : t('editor.agentEdited', {
              name: change.name?.trim().slice(0, 64) || t('editor.agentName'),
            })}
      </span>
      {!readOnly && status !== 'failed' && (
        <button
          type="button"
          className="shrink-0 font-medium text-[var(--nb-accent)]"
          disabled={status === 'busy'}
          onClick={() => void undo()}
        >
          {t('editor.undoText')}
        </button>
      )}
      <button
        type="button"
        aria-label={t('editor.dismissEdit')}
        onClick={() => useEditorStore.setState({ lastAgentChange: null })}
      >
        <X size={14} />
      </button>
    </div>
  );
}
