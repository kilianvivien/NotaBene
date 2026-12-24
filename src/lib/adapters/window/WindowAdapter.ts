/**
 * The application window itself.
 *
 * Concentration mode is the only thing that needs this: taking the whole screen
 * is what finally gets macOS to hide its own chrome — the traffic lights are
 * drawn by the OS over our overlay title bar, so no amount of CSS can retreat
 * them. Everything else about the window is the OS's business.
 */
export interface WindowAdapter {
  /**
   * Whether macOS draws a material behind the page (`tauri.conf.json`:
   * a transparent window with Liquid Glass on Tahoe, the sidebar material on
   * Sequoia). Only then may a surface be left see-through; a browser has
   * nothing behind the page, so every surface there stays opaque.
   */
  readonly windowMaterial: boolean;
  setFullscreen(on: boolean): Promise<void>;
  isFullscreen(): Promise<boolean>;
  /**
   * Report entering and leaving fullscreen, however it happened — the green
   * button and `⌃⌘F` are not ours, and the layout that reclaims the title bar's
   * band has to follow the window rather than our own flag. Returns the
   * unsubscribe.
   */
  onFullscreenChange(listener: (fullscreen: boolean) => void): Promise<() => void>;
  /**
   * Give the native window the appearance the app chose, or `null` to follow
   * the system. The web page is themed by CSS alone, but macOS draws the traffic
   * lights in the window's own appearance: a Light app on a Dark Mac otherwise
   * gets dark-mode buttons, whose pale rims vanish against a light title bar and
   * leave them looking squashed.
   */
  setTheme(theme: 'light' | 'dark' | null): Promise<void>;
  /**
   * Report whether the reader has asked for less transparency — once now, and
   * again whenever it changes. WebKit has no `prefers-reduced-transparency`,
   * so in the app the answer comes from macOS itself. Returns the unsubscribe.
   */
  onReduceTransparency(listener: (reduce: boolean) => void): Promise<() => void>;
  /** When the app's process started, in epoch milliseconds, or `null` where
   * there is no process of ours to time. Only the launch measurement asks. */
  processStartedAt(): Promise<number | null>;
}
