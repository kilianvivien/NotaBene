/**
 * Webview half of the MCP bridge.
 *
 * Native reads arrive as completed activities. Forwarded tools run through
 * the same command layer as the UI before the bridge answers.
 *
 * Handlers live in `toolHandlers.ts`; this file owns transport and error shape.
 */
import { mcp, type McpBridgeRequest } from '@/lib/adapters';
import { useEditorStore } from '@/lib/state/editorStore';
import { syncLibrary } from '@/lib/state/libraryChanges';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useMcpStore } from '@/lib/state/mcpStore';
import { watchYearWrite } from './yearWrite';
import { executeToolHandler, TOOL_HANDLERS, type ToolMethod } from './toolHandlers';

/** Structured error agents can branch on, rather than a bare string. */
export interface McpErrorPayload {
  code: string;
  message: string;
  recoverable: boolean;
  details?: unknown;
}

function isToolMethod(method: string): method is ToolMethod {
  return method in TOOL_HANDLERS;
}

/**
 * Start listening for forwarded tool calls. Returns an unsubscribe function;
 * calling it stops answering, which the Rust side sees as a timeout.
 */
export async function startAgentBridge(): Promise<() => void> {
  return mcp.onRequest((request) => {
    void handleRequest(request);
  });
}

async function handleRequest(request: McpBridgeRequest): Promise<void> {
  // These are subrequests of one native tool. Only its final receipt
  // enters the activity log. No second model call on an editor handoff.
  if (request.method === 'study_propose' || request.method === 'study_apply') {
    try {
      const answer =
        request.method === 'study_propose'
          ? await (await import('./studyProposal')).studyProposal(request.args)
          : await executeToolHandler('update_note', request.args, {
              source: 'agent',
              agentName: request.client?.name,
              agentRunId: request.client?.runId,
            });
      if (answer.ok) await mcp.respond(request.id, { ok: true, result: answer.value });
      else
        await respondError(request.id, {
          code: answer.code,
          message: answer.message,
          details: answer.details,
          recoverable: ['not_found', 'invalid_input', 'conflict'].includes(answer.code),
        });
    } catch (error) {
      await respondError(request.id, {
        code: 'internal_error',
        message: String(error),
        recoverable: false,
      });
    }
    return;
  }
  // Not a tool: the server asks for the held note's typing before an agent
  // reads it, so the read is what the student sees. Nothing to log.
  if (request.method === 'flush_editor') {
    await flushHeldNote(request.args);
    await mcp.respond(request.id, { ok: true, result: null });
    return;
  }
  const activityId = useMcpStore.getState().beginActivity(request);
  if (request.nativeOutcome) {
    useMcpStore.getState().finishActivity(activityId, request.nativeOutcome);
    if (request.nativeOutcome.ok && request.method === 'update_note') {
      // The store emits library-change before this receipt. Drain that batch
      // now instead of waiting 32 ms (or 250 ms behind PDF indexing).
      void syncLibrary().catch((error) => {
        useLibraryStore.setState({ error: String(error) });
      });
      watchYearWrite(request);
    }
    return;
  }
  let outcome: { ok: boolean; result?: unknown; error?: string } = {
    ok: false,
    error: 'request did not complete',
  };

  try {
    if (!isToolMethod(request.method)) {
      await respondError(request.id, {
        code: 'unknown_tool',
        message: `no such tool: ${request.method}`,
        recoverable: false,
      });
      outcome = { ok: false, error: `no such tool: ${request.method}` };
      return;
    }

    const result = await executeToolHandler(request.method, request.args, {
      source: 'agent',
      agentName: request.client?.name,
      agentRunId: request.client?.runId,
    });

    if (result.ok) {
      watchYearWrite(request);
      await mcp.respond(request.id, { ok: true, result: result.value });
      outcome = { ok: true, result: result.value };
    } else {
      await respondError(request.id, {
        code: result.code,
        message: result.message,
        // `not_found` and `invalid_input` are worth another attempt with
        // different arguments; a storage failure is not.
        recoverable:
          result.code === 'not_found' ||
          result.code === 'invalid_input' ||
          result.code === 'conflict',
        details: result.details,
      });
      outcome = { ok: false, error: result.message };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await respondError(request.id, {
      code: 'internal_error',
      message,
      recoverable: false,
    });
    outcome = { ok: false, error: message };
  } finally {
    useMcpStore.getState().finishActivity(activityId, outcome);
  }
}

async function flushHeldNote(args: unknown): Promise<void> {
  const noteId = (args as { noteId?: unknown } | null)?.noteId;
  const editor = useEditorStore.getState();
  if (typeof noteId === 'string' && editor.note?.id === noteId) await editor.flush();
}

async function respondError(id: string, error: McpErrorPayload): Promise<void> {
  await mcp.respond(id, { ok: false, error });
}
