import { Channel } from '@tauri-apps/api/core';
import { invoke } from '../ipc';
import { z } from 'zod';
import {
  LiveTranscriptEventSchema,
  SavedLiveTranscriptSchema,
} from '@/lib/schema/transcript';
import type { LiveTranscriptAdapter } from './LiveTranscriptAdapter';

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export const tauriLiveTranscriptAdapter: LiveTranscriptAdapter = {
  supported: () => true,

  start(request) {
    const id = request.recordingId;
    const output = new Channel<unknown>();
    output.onmessage = (payload) => {
      // Checked again here: the webview parses everything that crosses IPC.
      const parsed = LiveTranscriptEventSchema.safeParse(payload);
      if (parsed.success) request.onEvent(parsed.data);
    };
    const done = invoke('asr_live_start', {
      id,
      locale: request.locale,
      context: request.context,
      output,
    });
    // A failure before anyone awaits it is still reported through `done`.
    void done.catch(() => undefined);
    return {
      done,
      send: (pcm) => invoke('asr_live_audio', { id, data: base64(pcm) }),
      async stop() {
        await invoke('asr_live_stop', { id });
        await done;
      },
      cancel() {
        void invoke('asr_live_cancel', { id }).catch(() => undefined);
      },
    };
  },

  async transcript(recordingId) {
    return SavedLiveTranscriptSchema.parse(
      await invoke('asr_live_transcript', { id: recordingId }),
    );
  },

  async unwritten() {
    return z.array(z.string()).parse(await invoke('asr_live_unwritten'));
  },

  async discard(recordingId) {
    await invoke('asr_live_discard', { id: recordingId });
  },
};
