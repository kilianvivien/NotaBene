import { beforeEach, describe, expect, it } from 'vitest';
import { createNote, type Note } from '@/lib/schema';
import {
  forgetAllRefusals,
  forgetRefusal,
  listRefusals,
  pairRefused,
  refuse,
  resetRefusalsForTest,
  respellingRefused,
  reviewPointRefused,
  reviewRefusal,
} from './refusals';
import { forgetRespellings, rememberRespellings, settleRespellings } from './respellings';

beforeEach(() => {
  localStorage.clear();
  resetRefusalsForTest();
});

describe('refused pairs', () => {
  it('hold in both directions, for their own kind, across a relaunch', () => {
    refuse({ kind: 'link', a: 'n1', b: 'n2' });
    refuse({ kind: 'link', a: 'n2', b: 'n1' });
    resetRefusalsForTest();
    expect(listRefusals()).toHaveLength(1);
    expect(pairRefused('link', 'n2', 'n1')).toBe(true);
    // One suggestion and nothing more.
    expect(pairRefused('related', 'n1', 'n2')).toBe(false);
    expect(pairRefused('link', 'n1', 'n3')).toBe(false);
  });

  it('can be taken back one at a time or all together', () => {
    refuse({ kind: 'link', a: 'n1', b: 'n2' });
    refuse({ kind: 'related', a: 'n1', b: 'n2' });
    refuse({ kind: 'related', a: 'n1', b: 'n3' });
    forgetRefusal({ kind: 'related', a: 'n2', b: 'n1' });
    expect(pairRefused('related', 'n1', 'n2')).toBe(false);
    expect(pairRefused('link', 'n1', 'n2')).toBe(true);
    forgetAllRefusals();
    resetRefusalsForTest();
    expect(listRefusals()).toEqual([]);
  });

  it('drops the oldest of a kind past the limit, and only of that kind', () => {
    refuse({ kind: 'word', heard: 'photosantes', term: 'photosynthese' });
    for (let i = 0; i <= 500; i += 1) refuse({ kind: 'link', a: 'n', b: String(i) });
    expect(pairRefused('link', 'n', '0')).toBe(false);
    expect(pairRefused('link', 'n', '1')).toBe(true);
    expect(respellingRefused('photosantes', 'photosynthese')).toBe(true);
  });

  it('survives storage it cannot read', () => {
    localStorage.setItem(
      'notabene.refusals.v1',
      '[{"kind":"link","a":"n1","b":"n2"},{"kind":"later"},7]',
    );
    resetRefusalsForTest();
    expect(listRefusals()).toHaveLength(1);
    localStorage.setItem('notabene.refusals.v1', '{');
    resetRefusalsForTest();
    expect(listRefusals()).toEqual([]);
  });
});

describe('refused review points', () => {
  const point = {
    kind: 'missed' as const,
    offsetMs: 60_000,
    text: 'The demand curve for insulin is almost vertical.',
  };

  it('recognise the same point worded again, and not its neighbour', () => {
    refuse(reviewRefusal('n1', 'rec', point));
    const again = 'Insulin has an almost vertical demand curve, so price matters little.';
    expect(reviewPointRefused('rec', { ...point, text: again })).toBe(true);
    expect(
      reviewPointRefused('rec', { ...point, text: 'Taxes shift the supply curve left.' }),
    ).toBe(false);
    expect(reviewPointRefused('rec', { ...point, offsetMs: 600_000 })).toBe(false);
    expect(reviewPointRefused('rec', { ...point, kind: 'stressed' })).toBe(false);
    expect(reviewPointRefused('other', point)).toBe(false);
  });

  it('keep sorted words, never the sentence', () => {
    const refusal = reviewRefusal('n1', 'rec', point);
    expect(refusal.kind === 'review' && refusal.words).toEqual([
      'almost',
      'curve',
      'demand',
      'insulin',
      'vertical',
    ]);
  });
});

describe('respellings put back', () => {
  const transcript = (text: string): Note => ({
    ...createNote(),
    id: 't1',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { audioAnchor: { recordingId: 'rec', offsetMs: 1000 } },
          content: [{ type: 'text', text }],
        },
      ],
    },
  });
  const word = { startMs: 1000, heard: 'cyclique', term: 'cyclisme' };

  it('are refused next time; one left alone is not', async () => {
    rememberRespellings('t1', [word]);
    await settleRespellings(async () => transcript('Un processus cyclisme.'));
    expect(respellingRefused('cyclique', 'cyclisme')).toBe(false);
    await settleRespellings(async () => transcript('Un processus cyclique.'));
    expect(respellingRefused('cyclique', 'cyclisme')).toBe(true);
  });

  it('stay forgotten once forgotten', async () => {
    rememberRespellings('t1', [word]);
    forgetRespellings(word);
    await settleRespellings(async () => transcript('Un processus cyclique.'));
    expect(respellingRefused('cyclique', 'cyclisme')).toBe(false);
  });
});
