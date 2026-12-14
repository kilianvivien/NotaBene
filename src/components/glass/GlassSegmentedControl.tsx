import { useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { cn } from '@/lib/utils/cn';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>;
  /** Unavailable for this particular thing, while the rest of the control
   * works — "this course" with the note in the inbox. */
  disabled?: boolean;
  /** Overrides the tooltip, which is where a disabled option says why. */
  title?: string;
}

interface GlassSegmentedControlProps<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onChange(value: T): void;
  label: string;
  className?: string;
  iconOnly?: boolean;
  disabled?: boolean;
  /**
   * Stretch to the caller's width and split it equally between the segments.
   *
   * Without this the control is as wide as its labels, which is fine in a
   * dialog and wrong in a 280px inspector: "Note + connaissances de l'IA" is
   * three times "Note only", and the intrinsic width simply left the pane.
   * Filled segments share the room and ellipsise, so a long translation
   * shortens instead of escaping.
   */
  fill?: boolean;
}

export function GlassSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
  iconOnly = false,
  disabled = false,
  fill = false,
}: GlassSegmentedControlProps<T>) {
  const group = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  // Animate the first placement only after there was one, so the thumb does
  // not slide in from the left edge when the control mounts.
  const [placed, setPlaced] = useState(false);
  const index = options.findIndex((option) => option.value === value);

  /**
   * One thumb that slides to the chosen segment, as AppKit's segmented control
   * does, instead of each segment repainting its own background. Measured
   * rather than computed from the index, because unfilled segments are as wide
   * as their labels; re-measured when the control resizes (the inspector
   * animates its width open).
   */
  useLayoutEffect(() => {
    const root = group.current;
    if (!root) return;
    const measure = () => {
      const button = root.querySelectorAll<HTMLElement>('[role="radio"]')[index];
      setThumb(button ? { left: button.offsetLeft, width: button.offsetWidth } : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [index, options.length]);

  useLayoutEffect(() => {
    if (thumb && !placed) {
      const frame = requestAnimationFrame(() => setPlaced(true));
      return () => cancelAnimationFrame(frame);
    }
  }, [thumb, placed]);

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      className={cn(
        'nb-segments glass-thin relative gap-0.5 rounded-nb-sm p-0.5',
        'border-[0.5px] border-[var(--nb-glass-border)]',
        fill ? 'flex w-full' : 'inline-flex',
        className,
      )}
    >
      {thumb && (
        <span
          aria-hidden
          className={cn(
            'nb-segment-thumb pointer-events-none absolute inset-y-0.5 left-0 rounded-[8px] shadow-sm',
            placed &&
              'transition-[transform,width] duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)] motion-reduce:transition-none',
          )}
          style={{ width: thumb.width, transform: `translateX(${thumb.left}px)` }}
        />
      )}
      {options.map((option) => {
        const Icon = option.icon;
        const on = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-label={iconOnly ? option.label : undefined}
            // Ellipsised text needs its full label somewhere reachable.
            title={option.title ?? (iconOnly || fill ? option.label : undefined)}
            aria-checked={on}
            disabled={disabled || option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'relative h-7 rounded-[8px] text-[12px] font-medium leading-tight',
              'inline-flex items-center justify-center gap-1.5',
              'transition-colors duration-[var(--nb-t-fast)]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
              'disabled:cursor-not-allowed disabled:opacity-50',
              // Filled segments split a fixed width, so their padding is room
              // taken from the label. 6px keeps "This course" and "Cette note"
              // whole in a 280px inspector, where 8px ellipsised both.
              fill ? 'min-w-0 flex-1 px-1.5' : 'px-3',
              on
                ? cn('text-nb-text', !thumb && 'bg-[var(--nb-glass-strong)] shadow-sm')
                : 'text-nb-text-2 hover:bg-[var(--nb-hover)] hover:text-nb-text',
            )}
          >
            {Icon && (
              <Icon
                size={14}
                aria-hidden
                className={cn(
                  'shrink-0 transition-colors duration-[var(--nb-t-fast)]',
                  on && iconOnly && 'text-[var(--nb-accent)]',
                )}
              />
            )}
            <span className={cn(iconOnly ? 'sr-only' : 'truncate')}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
