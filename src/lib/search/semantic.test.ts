import { expect, it } from 'vitest';
import { applyCorrections } from './semantic';

it('corrects the free words and leaves the rest as it was typed', () => {
  const corrections = [
    { from: 'lihgt', to: 'light' },
    { from: 'declaraton', to: 'déclaration' },
  ];
  const corrected = (raw: string) => applyCorrections(raw, corrections);
  expect(corrected('lihgt and lihgts')).toBe('light and lihgts');
  expect(corrected("l'declaraton, lihgt?")).toBe("l'déclaration, light?");
  expect(corrected('"lihgt" -lihgt lihgt')).toBe('"lihgt" -lihgt light');
  expect(corrected('course:lihgt course:"the lihgt" lihgt')).toBe(
    'course:lihgt course:"the lihgt" light',
  );
  expect(corrected('nothing wrong')).toBe('nothing wrong');
});
