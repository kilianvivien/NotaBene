// Types for `wer.mjs`, so the unit test that holds its arithmetic typechecks.
export function words(text: string): string[];
export function wordErrorRate(reference: string, hypothesis: string): number;
export function pcmFromWav(bytes: Uint8Array): Uint8Array;
