import { agentStep } from '@/lib/core';
import { isTauri } from '@/lib/platform/runtime';
import { invoke } from '../ipc';

/** Same Rust state machine in a desktop run and the offline corpus. */
export async function advanceAgent(input: string): Promise<string> {
  return isTauri ? invoke('agent_step', { input }) : agentStep(input);
}
