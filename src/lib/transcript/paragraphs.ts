/**
 * Group a transcript into paragraphs a student can read and click (plan
 * §10.3). The rule — a sentence end with a pause, about thirty seconds of
 * speech, a long gap, a hard ceiling — is
 * `notabene_core::transcript::group_paragraphs`.
 */
import type { TranscriptSegment, TranscriptWord } from '@/lib/schema';
import { coreGroupParagraphs } from '@/lib/core';

export { PARAGRAPH_PAUSE_MS, PARAGRAPH_TARGET_MS } from '@/lib/core';

export interface TranscriptParagraph {
  startMs: number;
  endMs: number;
  /** Words where the engine had them; one pseudo-word per segment where it
   * did not, with no confidence. */
  words: TranscriptWord[];
}

export function groupParagraphs(segments: TranscriptSegment[]): TranscriptParagraph[] {
  return coreGroupParagraphs(segments) as TranscriptParagraph[];
}
