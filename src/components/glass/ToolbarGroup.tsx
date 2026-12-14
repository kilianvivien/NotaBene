import type { ReactNode } from 'react';
import { cn } from '@/lib/utils/cn';

interface ToolbarGroupProps {
  /** Names the group for VoiceOver, which announces it before its buttons. */
  label: string;
  className?: string;
  children: ReactNode;
}

/** Related toolbar buttons on one glass capsule, as Tahoe's toolbars group
 * them. The buttons inside stay ordinary `GlassIconButton`s. */
export function ToolbarGroup({ label, className, children }: ToolbarGroupProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        'nb-capsule inline-flex shrink-0 items-center gap-0.5 p-[3px]',
        className,
      )}
    >
      {children}
    </div>
  );
}
