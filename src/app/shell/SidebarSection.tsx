/**
 * A collapsible sidebar section. Split from `Sidebar` (plan §6 item 6); the
 * collapsed state it is drawn from is in `sidebarState.ts`.
 */
import { ChevronRight } from 'lucide-react';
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
    <section>
      <div className="group/section mb-1 flex min-h-6 items-center justify-between gap-1 pl-1 pr-2">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={() => onToggle(id)}
          className="flex min-w-0 items-center gap-1 rounded-nb-sm px-1 py-0.5 text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:text-nb-text-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]"
        >
          <ChevronRight
            size={11}
            aria-hidden
            className={cn(
              'shrink-0 transition-transform duration-[var(--nb-t-base)] ease-[var(--nb-ease-out)]',
              !collapsed && 'rotate-90',
            )}
          />
          <h2 className="min-w-0 truncate text-[11.5px] font-semibold">{title}</h2>
          {collapsed && count > 0 && (
            <span className="ml-1 rounded-full bg-[var(--nb-hover)] px-1.5 text-[10.5px] font-medium tabular-nums text-nb-text-3">
              {count}
            </span>
          )}
        </button>
        {action}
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
