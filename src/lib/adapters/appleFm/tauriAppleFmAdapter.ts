import { invoke } from '../ipc';
import type { AppleFmAdapter } from './AppleFmAdapter';

export const tauriAppleFmAdapter: AppleFmAdapter = {
  preflight: () => invoke('apple_fm_preflight'),
  start: (port) => invoke('apple_fm_start', { port }),
  stop: () => invoke('apple_fm_stop'),
  status: () => invoke('apple_fm_status'),
  countTokens: (text) => invoke('apple_fm_count_tokens', { text }),
};
