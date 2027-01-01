import type { AcpChat, AcpCheck, AcpEngine, AcpScope } from '@/lib/schema/acp';
import type { AgentKept, AgentRunRecord } from '@/lib/schema';

export interface AcpChatRequest {
  engine: string;
  scope: AcpScope;
  /** Agents may only read: the student's global setting. */
  readOnly: boolean;
  language: string;
  today: string;
  /** What the student always wants of an agent. */
  standing: string;
}

export type AcpJournal = Pick<AgentRunRecord, 'touchedNotes' | 'undoJournal'>;

export type AcpDecision = 'once' | 'chat' | 'no';

/** The student's own agent, run by the desktop app. Rejects with an `ACP_*`
 * code (`ACP_ERRORS`), translated where it is shown. */
export interface AcpAdapter {
  /** Which engines are installed. Starts nothing. */
  engines(): Promise<AcpEngine[]>;
  /** Start one engine, ask whether it is ready, and end it. Sends no prompt. */
  check(engine: string): Promise<AcpCheck>;

  /** Start a chat and end the one there was. Sends no prompt. */
  openChat(request: AcpChatRequest): Promise<AcpChat>;
  /** The chat there is, whole. */
  chat(): Promise<AcpChat | null>;
  onChat(handler: (changed: AcpChat) => void): Promise<() => void>;
  send(
    chat: string,
    text: string,
    about: { noteId: string | null; selection: string | null },
  ): Promise<void>;
  /** End the turn. Answers with the messages that were not sent. */
  stop(chat: string): Promise<string[]>;
  /** `false` when the card is no longer open. */
  answer(chat: string, card: string, decision: AcpDecision): Promise<boolean>;
  signIn(chat: string, method: string): Promise<void>;
  /** What one turn changed, for `library.undoRun`. */
  journal(chat: string, runId: string): Promise<AcpJournal>;
  undone(chat: string, runId: string, kept: AgentKept[]): Promise<void>;
  closeChat(chat: string): Promise<void>;
}
