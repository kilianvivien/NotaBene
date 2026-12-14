import { useEffect, useState } from 'react';

/**
 * `mm:ss` since `startedAt`, ticking once a second, or an empty string when
 * there is no sitting. The interval only exists while concentration mode does —
 * a clock running behind a hidden bar for the life of the app is a heartbeat
 * nobody asked for.
 */
export function useElapsed(startedAt: number | null): string {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  if (startedAt === null) return '';
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
