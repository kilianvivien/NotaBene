/** Slices go to `src-tauri/src/recording.rs`, which appends and flushes each
 * one before answering. */
import { invoke } from '../ipc';

import { createMediaRecorderAdapter, type RecordingSink } from './mediaRecorderAdapter';

const tauriRecordingSink: RecordingSink = {
  begin: (id, noteId, mime) => invoke('recording_begin', { id, noteId, mime }),
  // Raw bytes, the id in a header: no base64 on either side of IPC.
  append: async (id, slice) => {
    await invoke('recording_append', await slice.arrayBuffer(), {
      headers: { 'x-notabene-recording': id },
    });
  },
  finish: (id) => invoke('recording_finish', { id }),
  discard: (id) => invoke('recording_discard', { id }),
  interrupted: () => invoke('recording_interrupted'),
};

export const tauriRecorderAdapter = Object.assign(
  createMediaRecorderAdapter(tauriRecordingSink),
  {
    probe: (id: string) => invoke('recording_probe', { id }),
  },
);
