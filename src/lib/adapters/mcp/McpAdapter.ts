/**
 * Control surface for the embedded MCP server.
 *
 * Rust sends completed native reads for activity logging and forwards
 * tools that still need the webview to agentBridge.ts for execution.
 */
export interface McpStatus {
  running: boolean;
  port: number | null;
  error: string | null;
}

/** Which of Claude's two apps has NotaBene in its settings file. */
export type ClaudeApps = import('../ipc.generated').ClaudeApps;

/** A native outcome is for the activity log only. */
export type McpBridgeRequest = import('../ipc.generated').BridgeRequestPayload;

export interface McpAdapter {
  writeForAgent?(method: string, args: unknown, runId: string): Promise<unknown>;
  readForAgent?(method: string, args: unknown): Promise<unknown>;
  start(token: string, preferredPort: number, scope: 'read' | 'write'): Promise<number>;
  stop(): Promise<void>;
  status(): Promise<McpStatus>;
  /** Subscribe to server lifecycle changes (bind, stop, unexpected failure). */
  onStatus(handler: (status: McpStatus) => void): Promise<() => void>;
  /** Subscribe to calls and native completions. Resolves to an unsubscribe function. */
  onRequest(handler: (request: McpBridgeRequest) => void): Promise<() => void>;
  /**
   * Tell the server which note the editor holds, or none. Agents' edits to
   * that note's text then come to the window instead of the store
   * (`docs/m3-coediting.md`). Resolves once the server has it, after any
   * native write already committing to the note.
   */
  setEditorLease(noteId: string | null): Promise<void>;
  /** Answer one forwarded tool call. Called by the agent bridge only. */
  respond(
    id: string,
    response: { ok: boolean; result?: unknown; error?: unknown },
  ): Promise<void>;
  /**
   * Add NotaBene to Claude Code and the Claude app, those that are on this
   * Mac. With `refresh`, only entries that are already there are corrected.
   */
  connectClaude(port: number, token: string, refresh: boolean): Promise<ClaudeApps>;
  /** Take NotaBene out of both again. */
  disconnectClaude(): Promise<void>;
}
