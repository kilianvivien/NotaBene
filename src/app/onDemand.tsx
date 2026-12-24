/**
 * A surface whose code loads the first time it is asked for.
 *
 * The shell used to import every dialog, so Settings, the graph and the import
 * readers were parsed before the last note could be shown (plan §2.1 step 2).
 * Once opened a surface stays mounted, exactly as it did when it was imported
 * eagerly: it keeps its own state, its running job and its closing animation.
 *
 * Not for a surface that is typed into the instant its shortcut is pressed:
 * while the code loads, the keystrokes would go to the note underneath.
 */
import { lazy, Suspense, useState, type ComponentType } from 'react';
import { useUiStore } from '@/lib/state/uiStore';

type UiState = ReturnType<typeof useUiStore.getState>;

export function onDemand(
  wanted: (state: UiState) => boolean,
  load: () => Promise<ComponentType>,
): ComponentType {
  const Surface = lazy(async () => ({ default: await load() }));
  return function OnDemand() {
    const open = useUiStore(wanted);
    const [opened, setOpened] = useState(open);
    if (open && !opened) setOpened(true);
    if (!opened) return null;
    return (
      <Suspense fallback={null}>
        <Surface />
      </Suspense>
    );
  };
}
