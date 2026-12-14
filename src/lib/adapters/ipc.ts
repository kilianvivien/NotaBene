import { invoke as tauriInvoke, type InvokeOptions } from '@tauri-apps/api/core';
import type { Ipc } from './ipc.generated';

type Empty = { [K in keyof Ipc]: Ipc[K]['args'] extends void ? K : never }[keyof Ipc];

// Keep the transport unchanged. Adapter return types can refine strings into
// domain enums, but must be assignable to the generated serde result.
interface Invoke {
  <K extends Empty, R extends Ipc[K]['result'] = Ipc[K]['result']>(
    command: K,
  ): Promise<R>;
  <K extends Exclude<keyof Ipc, Empty>, R extends Ipc[K]['result'] = Ipc[K]['result']>(
    command: K,
    args: NoInfer<Ipc[K]['args']>,
    options?: InvokeOptions,
  ): Promise<R>;
}
export const invoke: Invoke = tauriInvoke;
