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
  return (
    <div
      className={cn(
        'mx-auto flex max-w-md flex-col items-center gap-2 px-4 py-4 text-center text-[12px] text-nb-text-3',
        fill && 'flex-1 justify-center px-6',
      )}
    >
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
        <p className={cn(fill && 'text-[13px] text-nb-text-2')}>{message}</p>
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
