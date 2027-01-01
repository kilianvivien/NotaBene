/**
 * What Rust says about the student's own agents (plan §2.1). Not library data:
 * it crosses IPC and is never stored.
 */
import { z } from 'zod';

export const AcpEngineSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  maker: z.string().min(1),
  presence: z.enum(['missing', 'adapterMissing', 'installed']),
  program: z.string().nullable(),
  install: z.string().min(1),
  docs: z.string().url(),
  /** Even when told to ask, it reads files anywhere on the Mac unasked. */
  readsWithoutAsking: z.boolean(),
});
export type AcpEngine = z.infer<typeof AcpEngineSchema>;

export const AcpCheckSchema = z.object({
  signedIn: z.boolean(),
  version: z.string().nullable(),
  images: z.boolean(),
  resume: z.boolean(),
});
export type AcpCheck = z.infer<typeof AcpCheckSchema>;

export const ACP_ERRORS = [
  'ACP_MISSING',
  'ACP_ADAPTER_MISSING',
  'ACP_UNSUPPORTED_VERSION',
  'ACP_NO_HTTP_MCP',
  'ACP_CANNOT_ASK',
  'ACP_CRASHED',
  'ACP_TIMEOUT',
  'ACP_BUSY',
  'ACP_STORAGE',
  'ACP_UNSUPPORTED',
] as const;
export type AcpErrorCode = (typeof ACP_ERRORS)[number];
