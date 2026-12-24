import { invoke } from '../ipc';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { WindowAdapter } from './WindowAdapter';

export const tauriWindowAdapter: WindowAdapter = {
  windowMaterial: true,
  setFullscreen: (on) => getCurrentWindow().setFullscreen(on),
  isFullscreen: () => getCurrentWindow().isFullscreen(),
  setTheme: (theme) => getCurrentWindow().setTheme(theme),

  processStartedAt: () => invoke('process_started_at'),

  // Tauri has no fullscreen event, but a fullscreen transition is a resize, and
  // the window is the one that knows the answer afterwards.
  async onFullscreenChange(listener) {
    const window = getCurrentWindow();
    return window.onResized(() => {
      void window.isFullscreen().then(listener);
    });
  },

  // Subscribe before asking, so a change between the two is not lost; the
  // event payload is the new value (`accessibility.rs`).
  async onReduceTransparency(listener) {
    const stop = await listen<boolean>('reduce-transparency-changed', (event) =>
      listener(event.payload === true),
    );
    listener((await invoke('reduce_transparency')) === true);
    return stop;
  },
};
