import type { SearchModelStatus } from '../ipc.generated';
import { invoke } from '../ipc';
import type { SearchModel } from '../settings/SettingsAdapter';

export type { SearchModelStatus };

/** Which model reads the notes for search by meaning. The reading itself is
 * Rust's; what it finds comes back through the library adapter. */
export interface SearchModelAdapter {
  /** Use this model from now on. Choosing the one in use tries it again. */
  choose(model: SearchModel): Promise<void>;
  status(): Promise<SearchModelStatus>;
  /** Ask macOS for Apple's newer model, when it has only the older pair. */
  getApple(): Promise<void>;
  /** Fetch multilingual-e5-small. Settles when it is installed, or not. */
  download(): Promise<void>;
  cancelDownload(): Promise<void>;
  /** Refused while the downloaded model is the one in use. */
  remove(): Promise<void>;
}

export const tauriSearchModelAdapter: SearchModelAdapter = {
  choose: (model) => invoke('search_model_choose', { model }),
  status: () => invoke('search_model_status'),
  getApple: () => invoke('search_model_get_apple'),
  download: () => invoke('search_model_download'),
  cancelDownload: () => invoke('search_model_cancel_download'),
  remove: () => invoke('search_model_remove'),
};
