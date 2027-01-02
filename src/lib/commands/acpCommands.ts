/**
 * The student's own agent (plan §2.1). Rust finds, starts and ends the engine;
 * these wrappers only name what went wrong.
 */
import { acp, notifications, type AgentEngine } from '@/lib/adapters';
import i18n from '@/lib/i18n';
import { skillInstruction, skillPlan, skillScope } from '@/lib/ai/agentSkills';
import type { AcpDecision } from '@/lib/adapters/acp/AcpAdapter';
import { selectedText } from '@/lib/notes/selectedText';
import {
  ACP_ERRORS,
  type AcpChat,
  type AcpChatStorage,
  type AcpCheck,
  type AcpEngine,
  type AcpErrorCode,
  type AcpPick,
  type AcpSavedChat,
  type AcpScope,
} from '@/lib/schema/acp';
import { useAcpStore } from '@/lib/state/acpStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { localDay } from '@/lib/utils/calendar';
import { skillContextCommand, type PlanAgentSkillInput } from './agentCommands';
import { undoRunCommand } from './historyCommands';
import { fail, ok, type CommandResult } from './types';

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

/** Cards the student has to answer. */
export function openCards(chat: AcpChat | null): string[] {
  return (chat?.lines ?? []).flatMap(({ body }) => {
    if (body.kind === 'ask' && body.answer === 'open') return [body.ask];
    const waits =
      body.kind === 'change' && (body.answer === 'open' || body.answer === 'late');
    return waits ? [body.card.id] : [];
  });
}

/** Whether leaving the chat would cut something off. */
export const isAcpChatBusy = (chat: AcpChat | null): boolean =>
  chat?.state === 'working' || openCards(chat).length > 0;

/** Say that the agent is done or needs an answer, to a student who is looking
 * at something else. Without titles: it may show on a locked screen. */
function tellAway(before: AcpChat | null, after: AcpChat | null): void {
  if (!before || !after || before.id !== after.id) return;
  if (!document.hidden && document.hasFocus()) return;
  const known = new Set(openCards(before));
  const asks = openCards(after).some((card) => !known.has(card));
  const done = before.state === 'working' && after.state !== 'working';
  if (!asks && !done) return;
  void notifications.notify({
    title: after.name,
    body: i18n.t(asks ? 'ownAgent.chat.notifyAsks' : 'ownAgent.chat.notifyDone'),
  });
}

/** Hear the chat from now on, and pick up one that was under way. */
export function listenToAcpChat(): Promise<() => void> {
  listening ??= (async () => {
    const stop = await acp.onChat((changed) => {
      const before = useAcpStore.getState().chat;
      useAcpStore.getState().merge(changed);
      tellAway(before, useAcpStore.getState().chat);
    });
    if (!useAcpStore.getState().chat) useAcpStore.getState().open(await acp.chat());
    return stop;
  })();
  return listening;
}

/** Start a chat, or go on with one that was kept. This starts the engine, and
 * sends it nothing yet. */
export const openAcpChatCommand = (
  engine: AgentEngine,
  language: string,
  saved: string | null = null,
): Promise<AcpResult<void>> =>
  named(async () => {
    await listenToAcpChat();
    // A turn can take minutes, and the student is free to leave meanwhile.
    void notifications.requestPermission();
    const { settings, update } = useSettingsStore.getState();
    const picked = settings.ownAgentPicks[engine] ?? {};
    const chat = await acp.openChat({
      engine,
      chat: saved,
      language,
      // The model first: another one can offer other efforts.
      picks: (['model', 'effort'] as const).flatMap((kind) =>
        picked[kind] ? [{ kind, value: picked[kind] }] : [],
      ),
      readOnly: settings.mcpScope === 'read',
      today: localDay(new Date()),
      standing: settings.agentInstructions,
    });
    useAcpStore.getState().open(chat);
    // What was told before this chat was known here.
    const whole = await acp.chat();
    if (whole) useAcpStore.getState().merge(whole);
    const started = useSettingsStore.getState().settings.ownAgentsStarted;
    if (!started.includes(engine))
      await update({ ownAgentsStarted: [...started, engine] });
  });

/** Say something, with the note that is open, what is selected in it, and what
 * the agent may reach from now on. Rust leaves the note out when it may not. */
export const sendAcpMessageCommand = (
  chat: string,
  text: string,
  scope: AcpScope,
  shown: string | null = null,
): Promise<AcpResult<void>> => {
  const noteId = useEditorStore.getState().note?.id ?? null;
  return named(() =>
    acp.send(chat, text, {
      noteId,
      selection: noteId && selectedText(),
      scope,
      shown,
    }),
  );
};

/** A built-in skill, as a message: its procedure, in the scope it works in. */
export async function sendAcpSkillCommand(
  chat: string,
  input: PlanAgentSkillInput,
): Promise<CommandResult<void>> {
  const found = await skillContextCommand(input);
  if (!found.ok) return found;
  const context = found.value;
  const plan = skillPlan(input.skill, context, (key, values) => i18n.t(key, values));
  const sent = await sendAcpMessageCommand(
    chat,
    skillInstruction(input.skill, context),
    skillScope(input.skill, context),
    `${i18n.t(`agent.skills.${input.skill}.name`)}\n${plan.summary}`,
  );
  return sent.ok ? ok(undefined) : fail('conflict', sent.code, { acp: sent.code });
}

/** Work with another model, or think more or less, in this chat and the next. */
export const chooseAcpOptionCommand = (
  chat: string,
  engine: AgentEngine,
  pick: AcpPick,
): Promise<AcpResult<void>> =>
  named(async () => {
    await acp.choose(chat, pick);
    const { settings, update } = useSettingsStore.getState();
    const picks = { ...settings.ownAgentPicks[engine], [pick.kind]: pick.value };
    await update({ ownAgentPicks: { ...settings.ownAgentPicks, [engine]: picks } });
  });

/** Who works in Agent mode from now on. The chat there was ends here. */
export async function chooseAgentEngineCommand(engine: AgentEngine): Promise<void> {
  const { chat } = useAcpStore.getState();
  if (chat) await closeAcpChatCommand(chat.id);
  await useSettingsStore.getState().update({ agentEngine: engine });
}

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

export const listAcpChatsCommand = (): Promise<AcpResult<AcpSavedChat[]>> =>
  named(() => acp.chats());

/** Show one that was kept, in the place of the one there is. */
export const readAcpChatCommand = (chat: string): Promise<AcpResult<void>> =>
  named(async () => {
    const before = useAcpStore.getState().chat;
    if (before?.id === chat) return;
    const view = await acp.readChat(chat);
    if (before) await acp.closeChat(before.id);
    useAcpStore.getState().open(view);
  });

export const deleteAcpChatCommand = (chat: string): Promise<AcpResult<void>> =>
  named(async () => {
    await acp.deleteChat(chat);
    if (useAcpStore.getState().chat?.id === chat) useAcpStore.getState().open(null);
  });

export const acpChatStorageCommand = (): Promise<AcpResult<AcpChatStorage>> =>
  named(() => acp.chatStorage());

/** Delete every conversation kept on this Mac, whatever library it was about. */
export const clearAcpChatsCommand = (): Promise<AcpResult<void>> =>
  named(async () => {
    await acp.clearChats();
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
