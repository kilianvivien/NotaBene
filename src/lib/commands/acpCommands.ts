/**
 * The student's own agent (plan §2.1). Rust finds, starts and ends the engine;
 * these wrappers only name what went wrong.
 */
import { acp } from '@/lib/adapters';
import {
  ACP_ERRORS,
  type AcpCheck,
  type AcpEngine,
  type AcpErrorCode,
} from '@/lib/schema/acp';

export type AcpResult<T> = { ok: true; value: T } | { ok: false; code: AcpErrorCode };

async function named<T>(call: () => Promise<T>): Promise<AcpResult<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { ok: false, code: ACP_ERRORS.find((code) => code === text) ?? 'ACP_CRASHED' };
  }
}

export const listAcpEnginesCommand = (): Promise<AcpResult<AcpEngine[]>> =>
  named(() => acp.engines());

export const checkAcpEngineCommand = (engine: string): Promise<AcpResult<AcpCheck>> =>
  named(() => acp.check(engine));
