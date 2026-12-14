/**
 * A collapsible sidebar section. Split from `Sidebar` (plan §6 item 6); the
 * collapsed state it is drawn from is in `sidebarState.ts`.
 *
 * Drawn as a Tahoe source list draws its groups (2.0): a small heading with
 * nothing else on it until the pointer arrives, when the disclosure chevron
 * and the section's own action appear at its trailing end. Keyboard focus
 * shows them too, so neither is pointer-only.
 */
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import type { SectionId } from './sidebarState';

export function SidebarSection({
  id,
  title,
  count,
  collapsed,
  onToggle,
  action,
  children,
}: {
  id: SectionId;
  title: string;
  /** Shown while collapsed, so a folded section still says what it holds. */
  count: number;
  collapsed: boolean;
  onToggle(id: SectionId): void;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const bodyId = `nb-sidebar-${id}`;
  return (
    <section className="group/heading">
      <div className="flex h-7 items-center gap-1 pl-[9px] pr-1 pt-2">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={() => onToggle(id)}
          className="flex h-5 min-w-0 flex-1 items-center gap-1.5 rounded-[6px] text-left text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:text-nb-text-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]"
        >
          <h2 className="min-w-0 truncate text-[11px] font-semibold">{title}</h2>
          {collapsed && count > 0 && (
            <span className="text-[11px] tabular-nums text-nb-text-3">{count}</span>
          )}
          <ChevronDown
            size={12}
            strokeWidth={2}
            aria-hidden
            className={cn(
              'ml-auto shrink-0 opacity-0 transition-[transform,opacity] duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)] group-focus-within/heading:opacity-100 group-hover/heading:opacity-100',
              collapsed && '-rotate-90 opacity-100',
            )}
          />
        </button>
        {action && (
          <span className="flex shrink-0 opacity-0 transition-opacity duration-[var(--nb-t-fast)] group-focus-within/heading:opacity-100 group-hover/heading:opacity-100">
            {action}
          </span>
        )}
      </div>
      {/* Folded with a grid row rather than unmounted, so it can animate
          and so a drop target inside keeps its state. */}
      <div
        id={bodyId}
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)] motion-reduce:transition-none',
          collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100',
        )}
        inert={collapsed}
      >
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </section>
  );
}
