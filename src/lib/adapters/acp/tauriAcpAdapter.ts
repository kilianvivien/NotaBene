import { listen } from '@tauri-apps/api/event';
import { AgentRunRecordSchema } from '@/lib/schema';
import {
  AcpChatSchema,
  AcpChatStorageSchema,
  AcpCheckSchema,
  AcpEngineSchema,
  AcpSavedChatSchema,
} from '@/lib/schema/acp';
import { invoke } from '../ipc';
import type { AcpAdapter } from './AcpAdapter';

const JournalSchema = AgentRunRecordSchema.pick({
  touchedNotes: true,
  undoJournal: true,
});

export const tauriAcpAdapter: AcpAdapter = {
  engines: async () => AcpEngineSchema.array().parse(await invoke('acp_engines')),
  check: async (engine) => AcpCheckSchema.parse(await invoke('acp_check', { engine })),
  openChat: async (request) =>
    AcpChatSchema.parse(await invoke('acp_chat_open', { request })),
  chat: async () => AcpChatSchema.nullable().parse(await invoke('acp_chat_view')),
  onChat: (handler) =>
    listen<unknown>('acp-chat', (event) => handler(AcpChatSchema.parse(event.payload))),
  send: (chat, text, about) => invoke('acp_chat_send', { chat, text, about }),
  stop: (chat) => invoke('acp_chat_stop', { chat }),
  answer: (chat, card, decision) => invoke('acp_chat_answer', { chat, card, decision }),
  readOnly: (readOnly) => invoke('acp_read_only', { readOnly }),
  signIn: (chat, method) => invoke('acp_chat_sign_in', { chat, method }),
  choose: (chat, pick) => invoke('acp_chat_choose', { chat, pick }),
  journal: async (chat, runId) =>
    JournalSchema.parse(await invoke('acp_chat_journal', { chat, runId })),
  undone: (chat, runId, undone) => invoke('acp_chat_undone', { chat, runId, ...undone }),
  closeChat: (chat) => invoke('acp_chat_close', { chat }),
  chats: async () => AcpSavedChatSchema.array().parse(await invoke('acp_chats')),
  readChat: async (chat) => AcpChatSchema.parse(await invoke('acp_chat_read', { chat })),
  deleteChat: (chat) => invoke('acp_chat_delete', { chat }),
  chatStorage: async () => AcpChatStorageSchema.parse(await invoke('acp_chats_storage')),
  clearChats: () => invoke('acp_chats_clear'),
};

async function unsupported(): Promise<never> {
  throw new Error('ACP_UNSUPPORTED');
}

/** A page cannot start a program. */
export const unavailableAcpAdapter: AcpAdapter = {
  engines: unsupported,
  check: unsupported,
  openChat: unsupported,
  chat: async () => null,
  onChat: async () => () => {},
  send: unsupported,
  stop: unsupported,
  answer: unsupported,
  readOnly: async () => {},
  signIn: unsupported,
  choose: unsupported,
  journal: unsupported,
  undone: unsupported,
  closeChat: unsupported,
  chats: async () => [],
  readChat: unsupported,
  deleteChat: unsupported,
  chatStorage: async () => ({ count: 0, bytes: 0 }),
  clearChats: unsupported,
};
