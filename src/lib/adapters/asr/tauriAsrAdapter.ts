import type { Ipc } from '../ipc.generated';
/** Transcription through `src-tauri/src/asr/`. */
import { invoke } from '../ipc';
import { listen } from '@tauri-apps/api/event';
import { AppleSpeechStatusSchema } from '@/lib/schema';
import type { AsrAdapter } from './AsrAdapter';
import type { InstallProgress } from '../ipc.generated';

const INSTALL_PROGRESS_EVENT = 'notabene-asr-install-progress';

/** Rust answers with a string; the pipeline wants an `Error` whose message
 * starts with the code it translates. */
async function call<
  K extends Exclude<Extract<keyof Ipc, `asr_${string}`>, `asr_live_${string}`>,
>(command: K, args: Ipc[K]['args']): Promise<Ipc[K]['result']> {
  try {
    return await invoke(command, args);
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}

export const tauriAsrAdapter: AsrAdapter = {
  supported: () => true,

  prepare: (request) => call('asr_prepare', { request }),
  cancel: (jobId) => call('asr_cancel', { jobId }),
  release: (jobId) => call('asr_release', { jobId }),

  async appleStatus(locales) {
    const parsed = AppleSpeechStatusSchema.safeParse(
      await call('asr_apple_status', { locales }),
    );
    if (!parsed.success) {
      throw new Error('ASR_INVALID_RESPONSE: the speech helper answered nonsense');
    }
    return parsed.data;
  },

  async appleInstall(locale, onProgress) {
    const unlisten = await listen<InstallProgress>(INSTALL_PROGRESS_EVENT, (event) => {
      if (event.payload.locale === locale) onProgress?.(event.payload.fraction);
    });
    try {
      await call('asr_apple_install', { locale });
    } finally {
      unlisten();
    }
  },

  appleDetect: (jobId, locales) => call('asr_apple_detect', { jobId, locales }),
  appleTranscribe: (jobId, index, locale, context) =>
    call('asr_apple_transcribe', { jobId, index, locale, context }),
};
