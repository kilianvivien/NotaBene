import type {
  AcpChat,
  AcpChatStorage,
  AcpCheck,
  AcpEngine,
  AcpPick,
  AcpSavedChat,
  AcpScope,
} from '@/lib/schema/acp';
import type { AgentKept, AgentRestored, AgentRunRecord } from '@/lib/schema';

export interface AcpChatRequest {
  engine: string;
  /** One kept on this Mac, to go on with. */
  chat: string | null;
  /** The model and effort of the last chat with it. */
  picks: AcpPick[];
  /** Agents may only read: the student's global setting. */
  readOnly: boolean;
  language: string;
  today: string;
  /** What the student always wants of an agent. */
  standing: string;
}

/** What goes with a message, besides its words. */
export interface AcpAbout {
  noteId: string | null;
  selection: string | null;
  /** What the agent may reach from this message on. */
  scope: AcpScope | null;
  /** Shown instead of the words: the name of a skill. */
  shown: string | null;
}

export type AcpJournal = Pick<AgentRunRecord, 'touchedNotes' | 'undoJournal'>;

/** What an undo put back, and what it left. */
export interface AcpUndone {
  restored: AgentRestored;
  kept: AgentKept[];
}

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
  send(chat: string, text: string, about: AcpAbout): Promise<void>;
  /** End the turn. Answers with the messages that were not sent. */
  stop(chat: string): Promise<string[]>;
  /** `false` when the card is no longer open. */
  answer(chat: string, card: string, decision: AcpDecision): Promise<boolean>;
  /** The student's setting, also in the chat that is open. */
  readOnly(readOnly: boolean): Promise<void>;
  signIn(chat: string, method: string): Promise<void>;
  /** Between turns only. The chat then says what is on. */
  choose(chat: string, pick: AcpPick): Promise<void>;
  /** What one turn changed, for `library.undoRun`. */
  journal(chat: string, runId: string): Promise<AcpJournal>;
  undone(chat: string, runId: string, undone: AcpUndone): Promise<void>;
  /** End it. It stays on this Mac, and can be gone on with. */
  closeChat(chat: string): Promise<void>;

  /** The chats of this library kept on this Mac, newest first. */
  chats(): Promise<AcpSavedChat[]>;
  /** One of them, to be read. Starts nothing. */
  readChat(chat: string): Promise<AcpChat>;
  /** For good, with the folder its engine worked in. */
  deleteChat(chat: string): Promise<void>;
  /** What the chats of every library take up. */
  chatStorage(): Promise<AcpChatStorage>;
  /** Delete them all, the open one too. */
  clearChats(): Promise<void>;
}
