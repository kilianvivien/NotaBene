import { CircleAlert, FileText, LoaderCircle, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { GlassButton } from './GlassButton';

/**
 * The one empty, loading and error state (plan §6 item 6). Every surface that
 * has nothing to show, is still reading, or failed says so through this, so a
 * student meets one shape everywhere and each message can carry what to do
 * next — as `hint`, or as an `action` when the next step is a button.
 *
 * `fill` centres it in the space it is given (a list or a pane with nothing in
 * it); without it, it sits inline in the flow (under a heading, in a card).
 */
export function StateMessage({
  state,
  message,
  hint,
  action,
  icon,
  fill = false,
}: {
  state: 'loading' | 'empty' | 'error';
  message: string;
  hint?: string;
  action?: { label: string; run(): void };
  /** Replaces the state's own icon where the surface has a better one. */
  icon?: LucideIcon;
  fill?: boolean;
}) {
  const Icon =
    icon ?? { loading: LoaderCircle, empty: FileText, error: CircleAlert }[state];
  // Filling a pane, it is drawn as macOS draws an empty source list: a large
  // quiet glyph above a title, the hint beneath. Inline, one line suffices.
  if (fill) {
    return (
      <div className="mx-auto flex max-w-xs flex-1 flex-col items-center justify-center gap-1.5 px-6 py-6 text-center">
        <Icon
          size={30}
          strokeWidth={1.25}
          aria-hidden="true"
          className={cn(
            'mb-1.5 shrink-0 text-nb-text-3 opacity-70',
            state === 'loading' && 'motion-safe:animate-spin',
            state === 'error' && 'text-[var(--nb-warn)] opacity-100',
          )}
        />
        <p
          role={state === 'error' ? 'alert' : 'status'}
          className="text-[14px] font-semibold text-nb-text-2"
        >
          {message}
        </p>
        {hint && <p className="text-[12px] text-nb-text-3">{hint}</p>}
        {action && (
          <GlassButton size="sm" className="mt-2" onClick={action.run}>
            {action.label}
          </GlassButton>
        )}
      </div>
    );
  }
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-2 px-4 py-4 text-center text-[12px] text-nb-text-3">
      <div
        className="flex items-center justify-center gap-2"
        role={state === 'error' ? 'alert' : 'status'}
      >
        <Icon
          size={15}
          aria-hidden="true"
          className={
            state === 'loading' ? 'shrink-0 motion-safe:animate-spin' : 'shrink-0'
          }
        />
        <p>{message}</p>
      </div>
      {hint && <p className="text-[12px] text-nb-text-3">{hint}</p>}
      {action && (
        <GlassButton size="sm" onClick={action.run}>
          {action.label}
        </GlassButton>
      )}
    </div>
  );
}
