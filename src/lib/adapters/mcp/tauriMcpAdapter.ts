import i18n from '@/lib/i18n';
import type { BridgeRequestPayload, McpServerStatus } from '../ipc.generated';
import { invoke } from '../ipc';
import { listen } from '@tauri-apps/api/event';
import type { McpAdapter, McpStatus } from './McpAdapter';

export const tauriMcpAdapter: McpAdapter = {
  writeForAgent: (method, args, runId) => invoke('agent_write', { method, args, runId }),
  readForAgent: (method, args) => invoke('agent_read', { method, args }),
  start: (token: string, preferredPort: number, scope: 'read' | 'write') =>
    invoke('mcp_start_server', { token, preferredPort, scope }),
  stop: () => invoke('mcp_stop_server'),
  status: () => invoke('mcp_server_status'),
  onStatus: (handler) =>
    listen<McpServerStatus>('notabene-mcp-status', (event) => handler(event.payload)),

  onRequest: async (handler) => {
    const syncTitle = () =>
      invoke('mcp_set_untitled', { untitled: i18n.t('noteList.untitled') });
    await syncTitle();
    const stop = await listen<BridgeRequestPayload>('notabene-mcp-request', (event) =>
      handler(event.payload),
    );
    i18n.on('languageChanged', syncTitle);
    return () => {
      i18n.off('languageChanged', syncTitle);
      stop();
    };
  },

  respond: (id, response) => invoke('mcp_bridge_respond', { id, response }),
  setEditorLease: (noteId) => invoke('mcp_editor_lease', { noteId }),
  connectClaude: (port, token, refresh) =>
    invoke('mcp_connect_claude', { port, token, refresh }),
  disconnectClaude: () => invoke('mcp_disconnect_claude'),
};

/** The browser build has no loopback server to control. */
export const unavailableMcpAdapter: McpAdapter = {
  async start() {
    throw new Error('the MCP server requires the desktop app');
  },
  async stop() {},
  async status(): Promise<McpStatus> {
    return { running: false, port: null, error: null };
  },
  async onStatus() {
    return () => {};
  },
  async onRequest() {
    return () => {};
  },
  async respond() {},
  async setEditorLease() {},
  async connectClaude() {
    throw new Error('the MCP server requires the desktop app');
  },
  async disconnectClaude() {},
};
