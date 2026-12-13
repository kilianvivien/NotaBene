import { invoke } from '@tauri-apps/api/core';
import type { FetchedPage, WebAdapter, WikipediaHitPayload } from './WebAdapter';

export const tauriWebAdapter: WebAdapter = {
  fetchCalendar: (url) => invoke<string>('web_fetch_calendar', { url }),
  fetchPage: (url: string): Promise<FetchedPage> => invoke('web_fetch_page', { url }),
  searchWikipedia: (language: string, query: string): Promise<WikipediaHitPayload[]> =>
    invoke('wikipedia_search', { language, query }),
};

/**
 * The browser build cannot do this, and should not pretend to.
 *
 * `fetch` from the webview would be blocked by `connect-src` anyway, and
 * widening that policy to reach the whole web is precisely what routing the
 * request through Rust avoids.
 */
export const unavailableWebAdapter: WebAdapter = {
  fetchPage: async () => {
    throw new Error('unsupported:saving a web page needs the desktop app');
  },
  searchWikipedia: async () => {
    throw new Error('unsupported:searching Wikipedia needs the desktop app');
  },
};
