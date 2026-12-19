import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from '@/lib/utils/cn';

interface GlassIconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required: an icon-only control is invisible to VoiceOver without it. */
  label: string;
  /** Makes the button a toggle, announced as pressed or not. Leave it out for
   * a plain action — "New course" is not a switch, and saying "not pressed"
   * about it misdescribes it to VoiceOver. */
  active?: boolean;
  /** For anchoring a menu to the button. */
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
}

export function GlassIconButton({
  label,
  active,
  className,
  children,
  ref,
  ...rest
}: GlassIconButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn(
        'inline-flex size-8 items-center justify-center rounded-full',
        'text-nb-text-2 transition-colors duration-[var(--nb-t-fast)]',
        'hover:bg-[var(--nb-hover)] hover:text-nb-text',
        'active:bg-[var(--nb-active)] disabled:pointer-events-none disabled:opacity-40',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
        active && 'bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
