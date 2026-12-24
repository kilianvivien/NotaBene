// Word error rate, for `pnpm eval:asr`. Pure, so it is unit-tested
// (`src/lib/transcript/wer.test.ts`) and the Mac-only harness only measures.

/** Lowercase words, punctuation out, apostrophes kept inside words (l’examen),
 * accents kept: a missing accent is a real error in a French transcript. */
export function words(text) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}

/** Substitutions, deletions and insertions over the reference's word count. */
export function wordErrorRate(reference, hypothesis) {
  const ref = words(reference);
  const hyp = words(hypothesis);
  if (!ref.length) return hyp.length ? 1 : 0;
  let previous = Array.from({ length: hyp.length + 1 }, (_, index) => index);
  for (let i = 1; i <= ref.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= hyp.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[hyp.length] / ref.length;
}

/** 16 kHz mono 16-bit PCM from a WAV file's bytes, or an explanation. */
export function pcmFromWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let offset = 12;
  let format = null;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      format = {
        encoding: view.getUint16(offset + 8, true),
        channels: view.getUint16(offset + 10, true),
        rate: view.getUint32(offset + 12, true),
        bits: view.getUint16(offset + 22, true),
      };
    } else if (id === 'data') {
      if (
        !format ||
        format.encoding !== 1 ||
        format.channels !== 1 ||
        format.rate !== 16_000 ||
        format.bits !== 16
      ) {
        throw new Error(
          'needs 16 kHz mono 16-bit PCM: afconvert -f WAVE -d LEI16@16000 -c 1 in.m4a out.wav',
        );
      }
      return bytes.subarray(offset + 8, offset + 8 + size);
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('the WAV file has no data chunk');
}
