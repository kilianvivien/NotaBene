import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import {
  acp,
  mcp,
  secrets,
  type AppSettings,
  type ClaudeApps,
  type McpBridgeRequest,
  type McpStatus,
} from '@/lib/adapters';
import { platformRuntime } from '@/lib/platform/runtime';
import { useSettingsStore } from './settingsStore';
import { useUiStore } from './uiStore';

const MCP_TOKEN_KEY = 'mcp-pairing-token';
const MAX_SESSION_ACTIVITIES = 100;

export type McpActivityStatus = 'running' | 'succeeded' | 'failed';

export interface McpActivity {
  id: string;
  method: string;
  agentName: string;
  noteId: string | null;
  noteTitle: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: McpActivityStatus;
  error: string | null;
}

interface McpState {
  status: McpStatus;
  pending: boolean;
  error: string | null;
  /** Which of Claude's apps are connected, once it is known. */
  claude: ClaudeApps | null;
  activeRequests: number;
  activities: McpActivity[];

  initialize(): Promise<void>;
  refreshStatus(): Promise<void>;
  setEnabled(enabled: boolean): Promise<void>;
  /** Connect Claude Code and the Claude app, or take NotaBene out of them. */
  setClaude(on: boolean): Promise<void>;
  setScope(scope: 'read' | 'write'): Promise<void>;
  clearActivity(): void;
  beginActivity(request: McpBridgeRequest): string;
  finishActivity(
    id: string,
    outcome: { ok: boolean; result?: unknown; error?: string },
  ): void;
}

/** An entry of 2.0 for either app counts: it is corrected at launch. */
export function claudeConnected(settings: AppSettings): boolean {
  return (
    settings.mcpEnabled &&
    settings.mcpConfiguredClients.some((client) => client.startsWith('claude-'))
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function pairingToken(
  rotate = false,
): Promise<{ token: string; created: boolean }> {
  if (!rotate) {
    const existing = await secrets.get(MCP_TOKEN_KEY);
    if (existing) return { token: existing, created: false };
  }
  const token = randomToken();
  await secrets.set(MCP_TOKEN_KEY, token);
  return { token, created: true };
}

function requestTarget(request: McpBridgeRequest): {
  noteId: string | null;
  noteTitle: string | null;
} {
  if (!request.args || typeof request.args !== 'object') {
    return { noteId: null, noteTitle: null };
  }
  const args = request.args as Record<string, unknown>;
  const noteIds = Array.isArray(args.noteIds) ? args.noteIds : [];
  const moves = Array.isArray(args.moves) ? args.moves : [];
  const firstMove =
    moves[0] && typeof moves[0] === 'object'
      ? (moves[0] as Record<string, unknown>)
      : undefined;
  return {
    noteId:
      typeof args.noteId === 'string'
        ? args.noteId
        : typeof noteIds[0] === 'string'
          ? noteIds[0]
          : typeof firstMove?.noteId === 'string'
            ? firstMove.noteId
            : null,
    noteTitle: typeof args.title === 'string' ? args.title : null,
  };
}

function responseTarget(result: unknown): {
  noteId: string | null;
  noteTitle: string | null;
} {
  if (!result || typeof result !== 'object') {
    return { noteId: null, noteTitle: null };
  }
  const value = result as Record<string, unknown>;
  return {
    noteId: typeof value.id === 'string' ? value.id : null,
    noteTitle: typeof value.title === 'string' ? value.title : null,
  };
}

/**
 * The port may differ from last time, and NotaBene may have been moved. An
 * entry the student took out themselves stays out.
 */
async function refreshClaude(): Promise<void> {
  const { port } = useMcpStore.getState().status;
  if (port === null) return;
  try {
    const { token } = await pairingToken();
    const claude = await mcp.connectClaude(port, token, true);
    if (!claude.code && !claude.desktop) {
      await useSettingsStore.getState().update({ mcpConfiguredClients: [] });
    }
    useMcpStore.setState({ claude });
  } catch (error) {
    // The server runs all the same.
    useMcpStore.setState({ error: message(error) });
  }
}

export const useMcpStore = create<McpState>()(
  immer((set, get) => ({
    status: { running: false, port: null, error: null },
    pending: false,
    error: null,
    claude: null,
    activeRequests: 0,
    activities: [],

    async initialize() {
      if (!platformRuntime.capabilities.mcpServer) return;
      await get().refreshStatus();
      if (useSettingsStore.getState().settings.mcpEnabled) {
        await get().setEnabled(true);
      }
    },

    async refreshStatus() {
      if (!platformRuntime.capabilities.mcpServer) return;
      try {
        const status = await mcp.status();
        set((state) => {
          state.status = status;
          state.error = status.error;
        });
      } catch (error) {
        set((state) => {
          state.error = message(error);
        });
      }
    },

    async setEnabled(enabled) {
      if (!platformRuntime.capabilities.mcpServer) {
        set((state) => {
          state.error = 'the MCP server requires the desktop app';
        });
        return;
      }
      set((state) => {
        state.pending = true;
        state.error = null;
      });
      try {
        if (enabled) {
          const pairing = await pairingToken();
          if (pairing.created) {
            await useSettingsStore.getState().update({ mcpScope: 'read' });
          }
          const { mcpPort, mcpScope } = useSettingsStore.getState().settings;
          const port = await mcp.start(pairing.token, mcpPort, mcpScope);
          set((state) => {
            state.status = { running: true, port, error: null };
          });
        } else {
          await mcp.stop();
          set((state) => {
            state.status = { running: false, port: null, error: null };
          });
        }
        await useSettingsStore.getState().update({ mcpEnabled: enabled });
        if (enabled && claudeConnected(useSettingsStore.getState().settings)) {
          await refreshClaude();
        }
      } catch (error) {
        set((state) => {
          state.error = error instanceof Error ? error.message : String(error);
          state.status = { running: false, port: null, error: state.error };
        });
      } finally {
        set((state) => {
          state.pending = false;
        });
      }
    },

    async setClaude(on) {
      const update = useSettingsStore.getState().update;
      if (!on) {
        await get().setEnabled(false);
        await update({ mcpConfiguredClients: [] });
        try {
          await mcp.disconnectClaude();
        } catch (error) {
          set((state) => {
            state.error = message(error);
          });
        }
        set((state) => {
          state.claude = null;
        });
        return;
      }
      const wasRunning = get().status.running;
      // A new secret for each connection, so that turning this off and on
      // shuts out whoever had the last one. The first is made by `setEnabled`.
      if (!wasRunning && (await secrets.get(MCP_TOKEN_KEY))) await pairingToken(true);
      await get().setEnabled(true);
      const { port } = get().status;
      if (port === null) return;
      try {
        const { token } = await pairingToken();
        const claude = await mcp.connectClaude(port, token, false);
        await update({ mcpConfiguredClients: ['claude-code'] });
        set((state) => {
          state.claude = claude;
        });
      } catch (error) {
        // Nobody would use it.
        if (!wasRunning) await get().setEnabled(false);
        set((state) => {
          state.error = message(error);
        });
      }
    },

    async setScope(scope) {
      await useSettingsStore.getState().update({ mcpScope: scope });
      // The student's own agent reads the same setting, also in the middle of a chat.
      try {
        await acp.readOnly(scope === 'read');
      } catch (error) {
        set((state) => {
          state.error = message(error);
        });
      }
      if (useSettingsStore.getState().settings.mcpEnabled) {
        await get().setEnabled(true);
      }
    },

    clearActivity() {
      set((state) => {
        state.activities = [];
      });
    },

    beginActivity(request) {
      const id = request.id;
      const target = requestTarget(request);
      set((state) => {
        state.activeRequests += 1;
        state.activities.unshift({
          id,
          method: request.method,
          agentName: request.client?.name ?? '',
          noteId: target.noteId,
          noteTitle: target.noteTitle,
          startedAt: new Date().toISOString(),
          finishedAt: null,
          status: 'running',
          error: null,
        });
        if (state.activities.length > MAX_SESSION_ACTIVITIES) {
          state.activities.length = MAX_SESSION_ACTIVITIES;
        }
      });
      useUiStore.getState().setAgentBusy(true);
      return id;
    },

    finishActivity(id, outcome) {
      set((state) => {
        state.activeRequests = Math.max(0, state.activeRequests - 1);
        const activity = state.activities.find((entry) => entry.id === id);
        if (!activity) return;
        const target = responseTarget(outcome.result);
        activity.noteId ??= target.noteId;
        activity.noteTitle ??= target.noteTitle;
        activity.finishedAt = new Date().toISOString();
        activity.status = outcome.ok ? 'succeeded' : 'failed';
        activity.error = outcome.error ?? null;
      });
      useUiStore.getState().setAgentBusy(get().activeRequests > 0);
    },
  })),
);

export async function watchMcpStatus(): Promise<() => void> {
  if (!platformRuntime.capabilities.mcpServer) return () => {};
  return mcp.onStatus(() => {
    void useMcpStore.getState().refreshStatus();
  });
}
