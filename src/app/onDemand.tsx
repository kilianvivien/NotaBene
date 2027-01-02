import { lazy, Suspense, useState, type ComponentType } from 'react';
import { useUiStore } from '@/lib/state/uiStore';

type UiState = ReturnType<typeof useUiStore.getState>;

/**
 * A dialog whose code is loaded the first time it is asked for.
 *
 * Once opened it stays mounted, as every dialog here was before: a podcast
 * goes on playing and a closing sheet is seen leaving. Until then it costs
 * nothing at launch, and it does not render again on each keystroke.
 */
export function onDemand(
  load: () => Promise<ComponentType>,
  wanted: (state: UiState) => boolean,
): ComponentType {
  const Loaded = lazy(async () => ({ default: await load() }));
  return function OnDemand() {
    const open = useUiStore(wanted);
    const [opened, setOpened] = useState(open);
    if (open && !opened) setOpened(true);
    if (!opened) return null;
    return (
      <Suspense>
        <Loaded />
      </Suspense>
    );
  };
}
