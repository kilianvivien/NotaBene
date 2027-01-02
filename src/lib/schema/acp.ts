/**
 * What Rust says about the student's own agents (plan §2.1). Not library data:
 * it crosses IPC, and Rust alone keeps it, outside every backup and export.
 */
import { z } from 'zod';
import { AgentKeptSchema, AgentRestoredSchema, type AgentScope } from './agent';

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
  /** A conversation with it has been held, not only read about. */
  tried: z.boolean(),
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
  'ACP_ENDED',
  'ACP_MESSAGE',
  'ACP_UNRESPONSIVE',
  'ACP_SIGN_IN',
  'ACP_OPTION',
  'ACP_UNREADABLE',
] as const;
export type AcpErrorCode = (typeof ACP_ERRORS)[number];

/** What a chat may reach. The in-app agent's own three scopes. */
export type AcpScope = AgentScope;

const Named = z.object({ id: z.string(), title: z.string() });

/** A change to the library, built from the call that will run. */
export const AcpCardSchema = z.object({
  id: z.string().min(1),
  tool: z.string().min(1),
  /** Asked about every time: *Allow for this chat* is not offered. */
  always: z.boolean(),
  change: z.object({
    notes: z.array(Named),
    task: Named.nullable(),
    courses: z.array(Named),
    hunks: z.array(
      z.object({
        at: z.number(),
        before: z.array(z.string()),
        after: z.array(z.string()),
      }),
    ),
    arguments: z.unknown(),
  }),
});
export type AcpCard = z.infer<typeof AcpCardSchema>;

/** `late`: the agent stopped waiting, and the student can still answer. */
const Answer = z.enum([
  'open',
  'late',
  'allowed',
  'done',
  'failed',
  'refused',
  'withdrawn',
]);
export type AcpAnswer = z.infer<typeof Answer>;

const Body = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('student'), text: z.string() }),
  z.object({ kind: z.literal('agent'), text: z.string() }),
  z.object({ kind: z.literal('thought'), text: z.string() }),
  z.object({
    kind: z.literal('plan'),
    steps: z.array(z.object({ text: z.string(), status: z.string() })),
  }),
  z.object({
    kind: z.literal('tool'),
    title: z.string(),
    progress: z.enum(['running', 'done', 'failed', 'stopped']),
  }),
  z.object({
    kind: z.literal('ask'),
    ask: z.string().min(1),
    title: z.string(),
    detail: z.string(),
    cut: z.boolean(),
    answer: Answer,
  }),
  z.object({ kind: z.literal('read'), tool: z.string(), note: Named.nullable() }),
  z.object({
    kind: z.literal('change'),
    card: AcpCardSchema,
    answer: Answer,
    error: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('notice'),
    notice: z.enum([
      'stopped',
      'limit',
      'declined',
      'failed',
      'told',
      'forgotten',
      'refused',
    ]),
    detail: z.string(),
  }),
  z.object({
    kind: z.literal('undone'),
    undone: z.string(),
    /** `null` in a chat kept before this was counted. */
    restored: AgentRestoredSchema.nullable(),
    kept: z.array(AgentKeptSchema),
  }),
]);

export const AcpLineSchema = z.object({
  id: z.number().int().positive(),
  /** The turn it belongs to, which an undo goes by. */
  runId: z.string().nullable(),
  body: Body,
});
export type AcpLine = z.infer<typeof AcpLineSchema>;

/** The model an engine works with, or how hard it thinks. */
export const AcpOptionSchema = z.object({
  kind: z.enum(['model', 'effort']),
  current: z.string(),
  choices: z.array(
    z.object({
      value: z.string(),
      name: z.string(),
      description: z.string().nullable(),
    }),
  ),
});
export type AcpOption = z.infer<typeof AcpOptionSchema>;
export type AcpPick = { kind: AcpOption['kind']; value: string };

/** A chat, or what changed in it: then `lines` has only those that did. */
export const AcpChatSchema = z.object({
  id: z.string().min(1),
  engine: z.string().min(1),
  name: z.string().min(1),
  version: z.number().int(),
  /** `saved`: read from this Mac, with no engine until something is said. */
  state: z.enum(['starting', 'signedOut', 'ready', 'working', 'ended', 'saved']),
  error: z.string().nullable(),
  /** It could not be written down, and is gone when the app quits. */
  unsaved: z.boolean(),
  signIn: z.array(z.object({ id: z.string(), name: z.string() })),
  options: z.array(AcpOptionSchema),
  waiting: z.array(z.string()),
  lines: z.array(AcpLineSchema),
});
export type AcpChat = z.infer<typeof AcpChatSchema>;

/** A chat kept on this Mac, for the list. */
export const AcpSavedChatSchema = z.object({
  id: z.string().min(1),
  engine: z.string().min(1),
  title: z.string(),
  updatedAt: z.string(),
});
export type AcpSavedChat = z.infer<typeof AcpSavedChatSchema>;

/** What the chats of every library take up on this Mac. */
export const AcpChatStorageSchema = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().nonnegative(),
});
export type AcpChatStorage = z.infer<typeof AcpChatStorageSchema>;
