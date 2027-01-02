import { Suspense, useLayoutEffect, useState, type ComponentType } from 'react';
import { useUiStore } from '@/lib/state/uiStore';

type UiState = ReturnType<typeof useUiStore.getState>;

/**
 * A component whose code is loaded the first time it is shown.
 *
 * Not React's `lazy`: React holds back what follows a Suspense fallback for
 * 300 ms, so that placeholders do not flicker. There is no placeholder here,
 * and the code is on the student's own disk, so that was 300 ms of nothing
 * before a dialog or the graph first opened.
 */
export function loadable<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): ComponentType<Props> {
  let Loaded: ComponentType<Props> | null = null;
  return function Loadable(props: Props) {
    const [, setReady] = useState(false);
    const [failure, setFailure] = useState<{ error: unknown } | null>(null);
    useLayoutEffect(() => {
      if (Loaded) return;
      let active = true;
      load().then(
        (component) => {
          Loaded = component;
          if (active) setReady(true);
        },
        (error: unknown) => {
          if (active) setFailure({ error });
        },
      );
      return () => {
        active = false;
      };
    }, []);
    // To the error screen, as a failed `lazy` went.
    if (failure) throw failure.error;
    if (!Loaded) return null;
    return (
      <Suspense>
        <Loaded {...props} />
      </Suspense>
    );
  };
}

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
  const Loaded = loadable(load);
  return function OnDemand() {
    const open = useUiStore(wanted);
    const [opened, setOpened] = useState(open);
    if (open && !opened) setOpened(true);
    return opened ? <Loaded /> : null;
  };
}
