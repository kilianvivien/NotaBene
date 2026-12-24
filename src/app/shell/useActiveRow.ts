import { useEffect, useRef, useState } from 'react';

/**
 * The highlighted row of a result list that is still filling in.
 *
 * Results come from several places at different speeds. A row the student has
 * moved to keeps the highlight when rows appear above it, or Enter would open
 * whatever slid under the cursor. The first row is different: until they move,
 * the highlight means "the best result", whichever that is by now.
 */
export function useActiveRow(keys: string[]) {
  const [active, setActive] = useState(0);
  const seen = useRef(keys);

  useEffect(() => {
    const held = active > 0 ? seen.current[active] : undefined;
    seen.current = keys;
    const moved = held === undefined ? -1 : keys.indexOf(held);
    const next = moved >= 0 ? moved : Math.min(active, Math.max(keys.length - 1, 0));
    if (next !== active) setActive(next);
    // Only a change of rows moves the highlight; `active` is read as it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.join('\n')]);

  return [active, setActive] as const;
}
