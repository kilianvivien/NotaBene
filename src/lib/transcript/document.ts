/**
 * A transcript as note content (plan §10.3): one paragraph per
 * `TranscriptParagraph`, anchored to the recording at its start, with doubtful
 * words highlighted for review. The rule is
 * `notabene_core::transcript::transcript_blocks`; the blocks still reach a
 * note only through the command layer, which parses them.
 */
import type { DocNode } from '@/lib/schema';
import { coreTranscriptBlocks } from '@/lib/core';
import type { TranscriptParagraph } from './paragraphs';

/** Below this, a word is worth a second listen. */
export { REVIEW_CONFIDENCE } from '@/lib/core';

export function transcriptBlocks(
  paragraphs: TranscriptParagraph[],
  recordingId: string,
): { blocks: DocNode[]; passages: number } {
  return coreTranscriptBlocks(paragraphs, recordingId) as {
    blocks: DocNode[];
    passages: number;
  };
}
