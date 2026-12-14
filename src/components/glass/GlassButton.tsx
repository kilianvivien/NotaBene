import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils/cn';

interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'accent' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
}

const VARIANTS: Record<NonNullable<GlassButtonProps['variant']>, string> = {
  default: 'nb-button',
  accent: 'nb-button-accent',
  ghost: 'bg-transparent hover:bg-[var(--nb-hover)]',
  danger: 'nb-button-danger',
};

export function GlassButton({
  variant = 'default',
  size = 'md',
  className,
  ...rest
}: GlassButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-full font-medium',
        'transition-[background,filter,transform] duration-[var(--nb-t-fast)]',
        'active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' ? 'h-7 px-3 text-[12px]' : 'h-8 px-4 text-[13px]',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    />
  );
}
