import { CircleAlert, FileText, LoaderCircle } from 'lucide-react';
import { GlassButton } from './GlassButton';

export function FileStatus({
  state,
  message,
  action,
}: {
  state: 'loading' | 'empty' | 'error';
  message: string;
  action?: { label: string; run(): void };
}) {
  const Icon = { loading: LoaderCircle, empty: FileText, error: CircleAlert }[state];
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-2 px-4 py-4 text-center text-[12px] text-[var(--nb-text-3)]">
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
      {action && (
        <GlassButton size="sm" onClick={action.run}>
          {action.label}
        </GlassButton>
      )}
    </div>
  );
}
