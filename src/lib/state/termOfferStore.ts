/**
 * A word the student keeps fixing in transcripts, offered to the course's
 * terms. One at a time, and only for the note it was fixed in.
 */
import { create } from 'zustand';
import type { TermOffer } from '@/lib/transcript/fixes';

interface TermOfferState {
  offer: (TermOffer & { noteId: string }) | null;
}

export const useTermOfferStore = create<TermOfferState>(() => ({ offer: null }));
