import { AcpCheckSchema, AcpEngineSchema } from '@/lib/schema/acp';
import { invoke } from '../ipc';
import type { AcpAdapter } from './AcpAdapter';

export const tauriAcpAdapter: AcpAdapter = {
  engines: async () => AcpEngineSchema.array().parse(await invoke('acp_engines')),
  check: async (engine) => AcpCheckSchema.parse(await invoke('acp_check', { engine })),
};

/** A page cannot start a program. */
export const unavailableAcpAdapter: AcpAdapter = {
  async engines() {
    throw new Error('ACP_UNSUPPORTED');
  },
  async check() {
    throw new Error('ACP_UNSUPPORTED');
  },
};
