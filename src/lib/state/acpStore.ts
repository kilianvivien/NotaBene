/**
 * The chat with the student's own agent, as Rust last told it. Rust owns the
 * conversation, so nothing here is saved, and a closed panel loses nothing.
 */
import { create } from 'zustand';
import type { AcpChat, AcpLine } from '@/lib/schema/acp';

interface AcpState {
  chat: AcpChat | null;
  /** Replace the chat with a new one. */
  open(chat: AcpChat | null): void;
  /** Add what changed. An update to another chat is not for this one. */
  merge(changed: AcpChat): void;
}

export const useAcpStore = create<AcpState>((set) => ({
  chat: null,
  open: (chat) => set({ chat }),
  merge: (changed) =>
    set(({ chat }) => {
      if (!chat || chat.id !== changed.id) return {};
      // Events arrive in order, and the whole chat can be older than they are.
      const later = changed.version >= chat.version;
      const lines = new Map<number, AcpLine>(chat.lines.map((line) => [line.id, line]));
      for (const line of changed.lines) {
        if (later || !lines.has(line.id)) lines.set(line.id, line);
      }
      const sorted = [...lines.values()].sort((a, b) => a.id - b.id);
      return { chat: { ...(later ? changed : chat), lines: sorted } };
    }),
}));
