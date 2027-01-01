import type { AcpCheck, AcpEngine } from '@/lib/schema/acp';

/** The student's own agent, run by the desktop app. Rejects with an `ACP_*`
 * code (`ACP_ERRORS`), translated where it is shown. */
export interface AcpAdapter {
  /** Which engines are installed. Starts nothing. */
  engines(): Promise<AcpEngine[]>;
  /** Start one engine, ask whether it is ready, and end it. Sends no prompt. */
  check(engine: string): Promise<AcpCheck>;
}
