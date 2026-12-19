import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Which edges of a scroller have content cut off behind them.
 *
 * For a scroller over real window material — the sidebar — where a painted
 * gradient cannot match what is underneath: the caller masks the content
 * itself (`nb-edge-mask`), so rows fade into whatever the window shows.
 */
export function useScrollEdges<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ top: false, bottom: false });

  const measure = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const { scrollTop, scrollHeight, clientHeight } = element;
    const top = scrollTop > 1;
    const bottom = scrollTop + clientHeight < scrollHeight - 1;
    setEdges((current) =>
      current.top === top && current.bottom === bottom ? current : { top, bottom },
    );
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    measure();
    // The scroller resizing (window height), its rows growing (a course
    // expanding) and rows arriving (a section appearing once the library has
    // loaded) all change whether an edge is cut off.
    const resize =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const watch = () => {
      if (!resize) return;
      resize.disconnect();
      resize.observe(element);
      for (const child of element.children) resize.observe(child);
    };
    watch();
    const mutation =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(() => {
            watch();
            measure();
          });
    mutation?.observe(element, { childList: true, subtree: true });
    return () => {
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [measure]);

  return {
    ref,
    onScroll: measure,
    'data-fade-top': edges.top || undefined,
    'data-fade-bottom': edges.bottom || undefined,
  };
}
