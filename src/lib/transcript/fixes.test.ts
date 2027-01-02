import { beforeEach, describe, expect, it } from 'vitest';
import {
  declineTerm,
  forgetAllRefusals,
  isSpellingRefused,
  listRefusals,
  recordRespelled,
} from '@/lib/refusals/refusals';
import { learnFromTranscriptEdit, wordFixes } from './fixes';
import { correctFromVocabulary, type LectureTerm } from './vocabulary';

beforeEach(() => forgetAllRefusals());

const edit = (before: string, after: string, course: string | null = 'bio') =>
  learnFromTranscriptEdit(course, course ?? 'library', before, after);

describe('wordFixes', () => {
  it('reads replaced words, two for one included, and leaves the rest alone', () => {
    expect(
      wordFixes(
        'les thyloïdes de la photo santes',
        'les thylakoïdes de la photosynthèse',
      ),
    ).toEqual([
      { heard: 'thyloïdes', written: 'thylakoïdes' },
      { heard: 'photo santes', written: 'photosynthèse' },
    ]);
    expect(wordFixes('le cycle suit', 'le cycle de Calvin suit')).toEqual([]);
    expect(wordFixes('un deux trois', '')).toEqual([]);
  });
});

describe('learnFromTranscriptEdit', () => {
  it('does not respell a word again once the student changed it back', () => {
    const vocabulary: LectureTerm[] = [
      { term: 'cellules', key: 'cellules', source: 'curated' },
    ];
    const heard = () => [
      {
        startMs: 0,
        endMs: 300,
        words: [{ text: 'cellulos', start: 0, end: 0.3, confidence: 0.2 }],
      },
    ];
    const first = correctFromVocabulary(heard(), vocabulary);
    expect(first.respelled).toEqual([{ heard: 'cellulos', term: 'cellules' }]);
    recordRespelled('bio', first.respelled);

    expect(edit('des cellules, ici', 'des cellulos, ici')).toEqual([]);
    const refused = (word: string, term: string) => isSpellingRefused('bio', word, term);
    expect(correctFromVocabulary(heard(), vocabulary, refused).corrected).toBe(0);
    // Changing it forward again is the later decision.
    edit('des cellulos', 'des cellules');
    expect(isSpellingRefused('bio', 'cellulos', 'cellules')).toBe(false);
  });

  it('offers a term at the third same fix, spelled as written, until declined', () => {
    const fix = () => edit('l’thyloïdes sont là', 'l’Thylakoïdes, sont là');
    expect(fix()).toEqual([]);
    expect(fix()).toEqual([]);
    expect(fix()).toEqual([
      { courseId: 'bio', heard: 'thyloides', key: 'thylakoides', term: 'Thylakoïdes' },
    ]);
    declineTerm('bio', 'thyloides', 'thylakoides');
    expect(fix()).toEqual([]);
    expect(listRefusals()).toHaveLength(1);
  });

  it('counts a fix taken back as no fix', () => {
    edit('thyloïdes', 'thylakoïdes');
    edit('thyloïdes', 'thylakoïdes');
    edit('thylakoïdes', 'thyloïdes');
    expect(edit('thyloïdes', 'thylakoïdes')).toEqual([]);
    expect(edit('thyloïdes', 'thylakoïdes')).toHaveLength(1);
  });

  it('takes rewording, endings, accents and notes without a course for what they are', () => {
    for (let at = 0; at < 4; at += 1) {
      expect(edit('une grande maison', 'une immense maison')).toEqual([]);
      expect(edit('deux cycles', 'deux cycle')).toEqual([]);
      expect(edit('la synthese', 'la synthèse')).toEqual([]);
      expect(edit('thyloïdes', 'thylakoïdes', null)).toEqual([]);
    }
  });
});
