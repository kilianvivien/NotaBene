import { useEffect, useState } from 'react';
import { suggestSearchCommand } from '@/lib/commands';

/** A pause this long is the end of a word, not the middle of one. */
const SETTLED_MS = 250;

/**
 * What a search that found no text may have meant. `enabled` is the caller
 * saying it found none. The answer belongs to the exact search it was asked
 * about, so one that arrives late is never shown under other words.
 */
export function useSearchSuggestion(
  raw: string,
  enabled: boolean,
  courseId?: string,
): string | null {
  const [answer, setAnswer] = useState<{ raw: string; query: string } | null>(null);

  useEffect(() => {
    if (!enabled || !raw.trim()) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void suggestSearchCommand(raw, courseId).then((query) => {
        if (live) setAnswer(query ? { raw, query } : null);
      });
    }, SETTLED_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [courseId, enabled, raw]);

  return enabled && answer?.raw === raw ? answer.query : null;
}
