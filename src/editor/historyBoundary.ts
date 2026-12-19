import { closeHistory as closeLocalHistory } from '@tiptap/pm/history';
import type { Transaction } from '@tiptap/pm/state';

/** Discrete editor actions keep their boundaries under either history owner. */
export function closeHistory(transaction: Transaction) {
  return closeLocalHistory(transaction).setMeta('nbHistoryBoundary', true);
}
