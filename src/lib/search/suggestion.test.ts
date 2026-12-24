import { describe, expect, it } from 'vitest';
import { withSuggestions, wordsToCheck } from './suggestion';

describe('wordsToCheck', () => {
  it('asks only about plain words', () => {
    expect(
      wordsToCheck('eigenvetcor OR theorme course:Algebre -frce "exakt phrse" of'),
    ).toEqual(['eigenvetcor', 'theorme']);
    expect(wordsToCheck('tag:"linear algebar" matrx')).toEqual(['matrx']);
    expect(wordsToCheck('matrx "unfinishd phrase')).toEqual(['matrx']);
    expect(wordsToCheck('is:pinned "a" ')).toEqual([]);
  });
});

describe('withSuggestions', () => {
  const corrections = new Map([
    ['theorme', 'théorème'],
    ['energie', 'énergie'],
  ]);

  it('changes the word and nothing around it', () => {
    expect(withSuggestions('type:exam  theorme "theorme" -theorme', corrections)).toBe(
      'type:exam  théorème "theorme" -theorme',
    );
    expect(withSuggestions("l'energie, theorme?", corrections)).toBe(
      "l'énergie, théorème?",
    );
  });

  it('is null when there is nothing to change', () => {
    expect(withSuggestions('"theorme" force', corrections)).toBeNull();
  });
});
