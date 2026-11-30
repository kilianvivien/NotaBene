import { describe, expect, it } from 'vitest';
// The `pnpm eval:asr` harness's arithmetic (scripts/asr-wer/wer.mjs).
import { pcmFromWav, wordErrorRate, words } from '../../../scripts/asr-wer/wer.mjs';

describe('eval:asr word error rate', () => {
  it('counts substitutions, deletions and insertions against the reference', () => {
    expect(wordErrorRate('le cycle de Calvin', 'le cycle de Calvin')).toBe(0);
    expect(wordErrorRate('le cycle de Calvin', 'le cycle Calvin')).toBe(0.25);
    expect(wordErrorRate('le cycle de Calvin', 'le cycle de Kelvin')).toBe(0.25);
    expect(wordErrorRate('le cycle', 'le petit cycle')).toBe(0.5);
  });

  it('ignores case and punctuation, but not a missing accent', () => {
    expect(words('Ce sera à l’examen !')).toEqual(['ce', 'sera', 'à', "l'examen"]);
    expect(wordErrorRate('Ce sera à l’examen.', "ce sera a l'examen")).toBe(0.25);
  });

  it('reads 16 kHz mono PCM out of a WAV and refuses anything else', () => {
    const wav = (rate: number) => {
      const bytes = new Uint8Array(44 + 4);
      const view = new DataView(bytes.buffer);
      const put = (offset: number, text: string) =>
        [...text].forEach((c, i) => (bytes[offset + i] = c.charCodeAt(0)));
      put(0, 'RIFF');
      put(8, 'WAVE');
      put(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, rate, true);
      view.setUint16(34, 16, true);
      put(36, 'data');
      view.setUint32(40, 4, true);
      return bytes;
    };
    expect(pcmFromWav(wav(16_000)).length).toBe(4);
    expect(() => pcmFromWav(wav(44_100))).toThrow(/afconvert/);
  });
});
