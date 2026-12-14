/**
 * The sidebar state that is not library data: which sections this Mac keeps
 * collapsed, and the reordering arithmetic its drag targets share.
 */
import { useCallback, useState } from 'react';

export type SectionId = 'courses' | 'tags' | 'savedSearches' | 'templates' | 'library';

/** Collapsed sections are a view preference of this Mac, not library data,
 * so they live in `localStorage` — and a profile that refuses storage just
 * starts with every section open. */
const COLLAPSED_KEY = 'notabene.sidebar.collapsed';

function readCollapsed(): Set<SectionId> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(value) ? (value as SectionId[]) : []);
  } catch {
    return new Set();
  }
}

export function useCollapsedSections() {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggle = useCallback((id: SectionId) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        // Storage refused: the choice lasts for this session.
      }
      return next;
    });
  }, []);
  return { collapsed, toggle };
}

/** Move `movedId` to where `targetId` currently sits. */
export function reordered<T extends { id: string }>(
  items: T[],
  movedId: string,
  targetId: string,
): string[] {
  const ids = items.map((item) => item.id);
  const from = ids.indexOf(movedId);
  const to = ids.indexOf(targetId);
  if (from === -1 || to === -1) return ids;
  ids.splice(to, 0, ids.splice(from, 1)[0]!);
  return ids;
}
