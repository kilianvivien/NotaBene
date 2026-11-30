/**
 * Transcription's contract (plan §10.3).
 *
 * What an engine returns crosses a trust boundary twice over — a process that
 * read untrusted audio, or a provider's JSON — so it is parsed here before any
 * of it can reach a note. Times are seconds from the start of whatever was
 * sent: a window, for every engine; the pipeline shifts them onto the
 * lecture's clock.
 *
 * `confidence` is `null` where an engine has none. Never fold "no data" into
 * a number: a passage flagged for review because an engine reported nothing
 * is noise, and one left unflagged because "no data" read as 1.0 is worse.
 */
import { z } from 'zod';

const seconds = z.number().finite().nonnegative();

export const TranscriptWordSchema = z.object({
  text: z.string().min(1),
  start: seconds,
  end: seconds,
  confidence: z.number().min(0).max(1).nullable(),
});
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

export const TranscriptSegmentSchema = z.object({
  start: seconds,
  end: seconds,
  text: z.string(),
  words: z.array(TranscriptWordSchema).default([]),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

/** One window from `notabene-speech transcribe`. */
export const AppleTranscriptWindowSchema = z.object({
  language: z.string().min(2),
  segments: z.array(TranscriptSegmentSchema),
});

/** `notabene-speech status`. */
export const AppleSpeechStatusSchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  languages: z.array(
    z.object({
      locale: z.string().min(2),
      status: z.enum(['installed', 'supported', 'downloading', 'unsupported']),
    }),
  ),
});
export type AppleSpeechStatus = z.infer<typeof AppleSpeechStatusSchema>;

/** `notabene-speech detect`. */
export const AppleDetectSchema = z.object({
  language: z.string().min(2),
  scores: z.record(z.string(), z.number()).default({}),
});

/**
 * Mistral's `POST /v1/audio/transcriptions` with segment timestamps.
 *
 * Written from the API reference, not yet from a recorded response (plan
 * §10.3 step 1 owes that fixture), so it asks only for what a transcript
 * cannot do without and lets the rest pass: words are read if a segment
 * carries them, and a segment without times is refused rather than guessed.
 */
export const MistralTranscriptionSchema = z.object({
  text: z.string().default(''),
  language: z.string().nullable().optional(),
  segments: z
    .array(
      z.object({
        text: z.string(),
        start: seconds,
        end: seconds,
      }),
    )
    .default([]),
});

/** Albert's timestamped `diarized_json` response. Speaker ids and usage are
 * intentionally ignored: NotaBene anchors segments, without labelling people. */
export const AlbertTranscriptionSchema = z.object({
  text: z.string(),
  segments: z.array(
    z
      .object({ text: z.string(), start: seconds, end: seconds })
      .refine((segment) => segment.end >= segment.start),
  ),
});

/**
 * `notabene-speech live` (1.6, off by default), after `asr/live.rs` checked
 * it. Times are seconds from the first sample the helper was given, which is
 * the encoder's zero to within the capture graph's latency.
 */
export const LiveFinalSchema = z.object({
  type: z.literal('final'),
  text: z.string().min(1).max(20_000),
  start: seconds,
  end: seconds,
  words: z.array(TranscriptWordSchema).max(4_000).default([]),
});
export type LiveFinal = z.infer<typeof LiveFinalSchema>;

export const LiveTranscriptEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  /** The undecided words turned out to be nothing. */
  z.object({ type: z.literal('retract') }),
  z.object({
    type: z.literal('volatile'),
    text: z.string().min(1).max(20_000),
    start: seconds,
    end: seconds,
  }),
  LiveFinalSchema,
]);

/** What `asr/live.rs` kept beside a recording. The note and the language are
 * null only for a file whose first line was lost. */
export const SavedLiveTranscriptSchema = z.object({
  noteId: z.string().min(1).nullable(),
  locale: z.string().min(2).nullable(),
  finals: z.array(LiveFinalSchema),
});
export type SavedLiveTranscript = z.infer<typeof SavedLiveTranscriptSchema>;
export type LiveTranscriptEvent = z.infer<typeof LiveTranscriptEventSchema>;
