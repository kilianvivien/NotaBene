/**
 * Whether the reader has asked macOS to reduce transparency, as an attribute
 * the stylesheet can read: `data-reduce-transparency` on `<html>`.
 *
 * The media query would be the natural way, but WebKit does not implement
 * `prefers-reduced-transparency`, so in the app the frosted surfaces never
 * turned opaque. The window adapter asks macOS instead and reports changes, so
 * the setting takes effect without a relaunch.
 */
import { useEffect } from 'react';
import { appWindow } from '@/lib/adapters';

export function useReduceTransparencyAttribute(): void {
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const root = document.documentElement;
    const apply = (reduce: boolean) => {
      if (active) root.dataset.reduceTransparency = String(reduce);
    };

    appWindow
      .onReduceTransparency(apply)
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch((error: unknown) =>
        console.warn('Could not read the transparency preference', error),
      );

    return () => {
      active = false;
      unlisten?.();
      delete root.dataset.reduceTransparency;
    };
  }, []);
}
