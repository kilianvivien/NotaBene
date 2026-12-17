import type { BridgeRequestPayload, McpServerStatus } from '../ipc.generated';
import { invoke } from '../ipc';
import { listen } from '@tauri-apps/api/event';
import type { McpAdapter, McpClientId, McpStatus } from './McpAdapter';

export const tauriMcpAdapter: McpAdapter = {
  start: (token: string, preferredPort: number, scope: 'read' | 'write') =>
    invoke('mcp_start_server', { token, preferredPort, scope }),
  stop: () => invoke('mcp_stop_server'),
  status: () => invoke('mcp_server_status'),
  onStatus: (handler) =>
    listen<McpServerStatus>('notabene-mcp-status', (event) => handler(event.payload)),

  onRequest: (handler) =>
    listen<BridgeRequestPayload>('notabene-mcp-request', (event) =>
      handler(event.payload),
    ),

  respond: (id, response) => invoke('mcp_bridge_respond', { id, response }),
  setEditorLease: (noteId) => invoke('mcp_editor_lease', { noteId }),
  writeClientConfig: (client: McpClientId, port: number, token: string) =>
    invoke('mcp_write_client_config', { client, port, token }),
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
  async writeClientConfig() {
    throw new Error('the MCP server requires the desktop app');
  },
};
