import { useEffect, useState } from 'react';
import { meaningUnreadCommand } from '@/lib/commands';

const POLL_MS = 4000;

/**
 * How many notes search by meaning has yet to read, while a search is open.
 *
 * It looks again only while the count moves. An index that stopped part-way (a
 * read-only library, a helper that gave up) is not polled for as long as the
 * search stays open.
 */
export function useMeaningUnread(searching: boolean): number {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!searching) return;
    let live = true;
    let timer: number | undefined;
    const look = async (before: number) => {
      const now = await meaningUnreadCommand();
      if (!live) return;
      setUnread(now);
      if (now > 0 && now !== before) {
        timer = window.setTimeout(() => void look(now), POLL_MS);
      }
    };
    void look(0);
    return () => {
      live = false;
      window.clearTimeout(timer);
      setUnread(0);
    };
  }, [searching]);

  return unread;
}
