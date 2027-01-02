/**
 * The lecture review under way, or waiting for an answer (plan §4 item 4).
 *
 * Like a transcription, it outlives the popover that started it, and there is
 * one at a time. Accepting a row only stages it: `apply` writes everything
 * accepted at once, which is what makes the review one version and one undo.
 * Rows arrive as the lecture is read and can be decided on at once. Stopping,
 * or a failure on the way, keeps the ones that had arrived.
 */
import { create } from 'zustand';
import type { ReviewKind } from '@/lib/ai';
import {
  applyReviewCommand,
  reviewLectureCommand,
  undoReviewCommand,
  type CommandResult,
  type LectureReview,
  type ReviewReceipt,
} from '@/lib/commands';

export type ReviewDecision = 'accepted' | 'skipped';
type Failure = Extract<CommandResult<unknown>, { ok: false }>;

interface ReviewState {
  status: 'idle' | 'running' | 'ready' | 'failed';
  noteId: string | null;
  attachmentId: string | null;
  noteTitle: string;
  kinds: ReviewKind[];
  done: number;
  total: number;
  review: LectureReview | null;
  decisions: Record<string, ReviewDecision>;
  /** What the last Apply did; its rows have left the list. */
  receipt: ReviewReceipt | null;
  undone: boolean;
  /** A write is under way. */
  busy: boolean;
  failure: Failure | null;
  setKinds(kinds: ReviewKind[]): void;
  start(noteId: string, attachmentId: string, noteTitle: string): Promise<void>;
  cancel(): void;
  decide(id: string, decision: ReviewDecision | null): void;
  acceptAll(kind: ReviewKind): void;
  apply(): Promise<void>;
  undo(): Promise<void>;
  dismiss(): void;
}

let controller: AbortController | null = null;

const IDLE = {
  status: 'idle' as const,
  noteId: null,
  attachmentId: null,
  noteTitle: '',
  done: 0,
  total: 0,
  review: null,
  decisions: {},
  receipt: null,
  undone: false,
  busy: false,
  failure: null,
};

/** Whether the review has rows to decide on already. */
const found = () => Boolean(useReviewStore.getState().review?.proposals.length);

export const useReviewStore = create<ReviewState>((set, get) => ({
  ...IDLE,
  kinds: ['missed', 'stressed', 'task'],

  setKinds(kinds) {
    set({ kinds });
  },

  async start(noteId, attachmentId, noteTitle) {
    if (get().status === 'running' || get().busy) return;
    controller = new AbortController();
    const { signal } = controller;
    set({ ...IDLE, status: 'running', noteId, attachmentId, noteTitle });
    const result = await reviewLectureCommand(
      { noteId, attachmentId, kinds: get().kinds },
      {
        signal,
        onWindow: (done, total) => {
          if (!signal.aborted) set({ done, total });
        },
        onFindings: (review) => {
          if (!signal.aborted) set({ review });
        },
      },
    );
    // Cancelled, and possibly started again on another lecture since.
    if (controller?.signal !== signal) return;
    controller = null;
    if (result.ok) set({ status: 'ready', review: result.value });
    else if (result.code === 'cancelled') set({ ...IDLE });
    // What was found before it failed was paid for, and stays.
    else set({ status: found() ? 'ready' : 'failed', failure: result });
  },

  cancel() {
    controller?.abort();
    controller = null;
    if (found()) set({ status: 'ready' });
    else set({ ...IDLE });
  },

  decide(id, decision) {
    if (get().busy) return;
    const decisions = { ...get().decisions };
    if (decision) decisions[id] = decision;
    else delete decisions[id];
    set({ decisions });
  },

  acceptAll(kind) {
    if (get().busy) return;
    const decisions = { ...get().decisions };
    for (const proposal of get().review?.proposals ?? []) {
      // A row already waved away stays away.
      if (proposal.kind === kind) decisions[proposal.id] ??= 'accepted';
    }
    set({ decisions });
  },

  async apply() {
    const { review, decisions, busy, status } = get();
    // Until the last part is read the list still grows, and writes are made once.
    if (!review || busy || status === 'running') return;
    set({ busy: true, failure: null });
    const result = await applyReviewCommand(
      review,
      Object.keys(decisions).filter((id) => decisions[id] === 'accepted'),
    );
    // The panel may have been dismissed or restarted while this was writing.
    if (get().review !== review) return;
    if (!result.ok) {
      set({ busy: false, failure: result });
      return;
    }
    const left = review.proposals.filter(
      (proposal) => !result.value.applied.includes(proposal.id),
    );
    set({
      busy: false,
      undone: false,
      receipt: result.value,
      review: { ...review, proposals: left },
      // What could not be placed stays on the list, undecided.
      decisions: Object.fromEntries(
        Object.entries(decisions).filter(([, decision]) => decision === 'skipped'),
      ),
    });
  },

  async undo() {
    const { receipt, busy } = get();
    if (!receipt || busy) return;
    set({ busy: true, failure: null });
    const result = await undoReviewCommand(receipt);
    if (get().receipt !== receipt) return;
    set(
      result.ok
        ? { busy: false, receipt: null, undone: true }
        : { busy: false, failure: result },
    );
  },

  dismiss() {
    if (get().status === 'running' || get().busy) return;
    set({ ...IDLE });
  },
}));
