/**
 * Join per-window transcripts onto the lecture's clock (plan §10.3).
 *
 * The rule — the overlap midpoint, and dropping a segment-only repeat — is
 * `notabene_core::transcript::stitch_windows`, one stitcher for every engine
 * on either side of the bridge. This keeps the webview's types.
 */
import type { TranscriptSegment } from '@/lib/schema';
import type { AsrWindow } from '@/lib/adapters';
import { coreStitchWindows } from '@/lib/core';

export interface WindowTranscript {
  window: AsrWindow;
  /** Times relative to the window's start, as the engine returned them. */
  segments: TranscriptSegment[];
}

export function stitchWindows(windows: WindowTranscript[]): TranscriptSegment[] {
  return coreStitchWindows(windows) as TranscriptSegment[];
}
