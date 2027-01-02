import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

/** Lists waiting to hear that a menu closed over a row that no longer exists. */
const lists = new Set<() => void>();

/** A menu had the keyboard for a row, and the row went while it was open. */
export function rowFocusLost(): void {
  for (const check of lists) check();
}

/**
 * Keep the keyboard in a list when the row it was on leaves or moves.
 *
 * Archiving, trashing or completing a row from its menu takes the element that
 * had focus out of the page, and the browser then puts focus nowhere: the arrow
 * keys go dead until something is clicked. The next row takes over instead, or
 * the one before when it was the last, as in a macOS list.
 *
 * It only acts when focus is nowhere. Whoever moved on keeps what they have.
 */
export function useRowFocus(
  container: RefObject<HTMLElement | null>,
  /** The attribute that names a row. */
  attribute: string,
  /** What takes focus inside a row, when that is not the row itself. */
  target?: string,
) {
  const last = useRef<{ id: string; order: string[] } | null>(null);

  const check = useCallback(() => {
    const row = last.current;
    if (!row || !container.current) return;
    const rows = new Map(
      [...container.current.querySelectorAll<HTMLElement>(`[${attribute}]`)].map(
        (element) => [element.getAttribute(attribute)!, element],
      ),
    );
    if (rows.has(row.id)) row.order = [...rows.keys()];
    if (document.activeElement && document.activeElement !== document.body) return;
    const at = row.order.indexOf(row.id);
    const next = [
      row.id,
      ...row.order.slice(at + 1),
      ...row.order.slice(0, Math.max(at, 0)).reverse(),
    ].find((id) => rows.has(id));
    const element = next === undefined ? undefined : rows.get(next);
    (target ? element?.querySelector<HTMLElement>(target) : element)?.focus({
      preventScroll: true,
    });
  }, [container, attribute, target]);

  useLayoutEffect(check);
  useLayoutEffect(() => {
    lists.add(check);
    return () => {
      lists.delete(check);
    };
  }, [check]);

  return {
    onFocus(event: { target: EventTarget }) {
      const id = (event.target as Element)
        .closest(`[${attribute}]`)
        ?.getAttribute(attribute);
      last.current = id ? { id, order: last.current?.order ?? [] } : null;
      check();
    },
    onBlur(event: { relatedTarget: EventTarget | null }) {
      // A menu holds focus for the row it was opened on.
      const to = event.relatedTarget as Element | null;
      if (to && !container.current?.contains(to) && !to.closest('[role="menu"]'))
        last.current = null;
    },
  };
}
