/**
 * The student's own agent (plan §2.1). Rust finds, starts and ends the engine;
 * these wrappers only name what went wrong.
 */
import { acp } from '@/lib/adapters';
import type { AcpDecision } from '@/lib/adapters/acp/AcpAdapter';
import { selectedText } from '@/lib/notes/selectedText';
import {
  ACP_ERRORS,
  type AcpCheck,
  type AcpEngine,
  type AcpErrorCode,
  type AcpScope,
} from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { localDay } from '@/lib/utils/calendar';
import { undoRunCommand } from './historyCommands';
import { fail, type CommandResult } from './types';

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

let listening: Promise<() => void> | null = null;

/** Hear the chat from now on, and pick up one that was under way. */
export function listenToAcpChat(): Promise<() => void> {
  listening ??= (async () => {
    const stop = await acp.onChat((changed) => useAcpStore.getState().merge(changed));
    if (!useAcpStore.getState().chat) useAcpStore.getState().open(await acp.chat());
    return stop;
  })();
  return listening;
}

/** Start a chat. This starts the engine, and sends it nothing yet. */
export const openAcpChatCommand = (
  engine: string,
  scope: AcpScope,
  language: string,
): Promise<AcpResult<void>> =>
  named(async () => {
    await listenToAcpChat();
    const { settings } = useSettingsStore.getState();
    const chat = await acp.openChat({
      engine,
      scope,
      language,
      readOnly: settings.mcpScope === 'read',
      today: localDay(new Date()),
      standing: settings.agentInstructions,
    });
    useAcpStore.getState().open(chat);
    // What was told before this chat was known here.
    const whole = await acp.chat();
    if (whole) useAcpStore.getState().merge(whole);
  });

/** Say something, with the note that is open and what is selected in it. Rust
 * leaves both out when the chat may not reach that note. */
export const sendAcpMessageCommand = (
  chat: string,
  text: string,
): Promise<AcpResult<void>> => {
  const noteId = useEditorStore.getState().note?.id ?? null;
  return named(() =>
    acp.send(chat, text, { noteId, selection: noteId && selectedText() }),
  );
};

export const stopAcpTurnCommand = (chat: string): Promise<AcpResult<string[]>> =>
  named(() => acp.stop(chat));

export const answerAcpCardCommand = (
  chat: string,
  card: string,
  decision: AcpDecision,
): Promise<AcpResult<boolean>> => named(() => acp.answer(chat, card, decision));

export const signInAcpCommand = (
  chat: string,
  method: string,
): Promise<AcpResult<void>> => named(() => acp.signIn(chat, method));

export const closeAcpChatCommand = (chat: string): Promise<AcpResult<void>> =>
  named(async () => {
    await acp.closeChat(chat);
    useAcpStore.getState().open(null);
  });

/** Take back everything one turn changed, by the in-app agent's rules. */
export async function undoAcpTurnCommand(
  chat: string,
  runId: string,
): Promise<CommandResult<void>> {
  const journal = await named(() => acp.journal(chat, runId));
  if (!journal.ok) return fail('conflict', journal.code, { acp: journal.code });
  const undone = await undoRunCommand({ id: runId, ...journal.value });
  if (!undone.ok) return undone;
  const told = await named(() => acp.undone(chat, runId, undone.value));
  return told.ok
    ? { ok: true, value: undefined }
    : fail('conflict', told.code, { acp: told.code });
}
