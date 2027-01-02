import { beforeEach, describe, expect, it } from 'vitest';
import {
  allowCompletion,
  forgetAllRefusals,
  forgetRefusal,
  isCompletionRefused,
  isPairRefused,
  isSamePoint,
  isSpellingRefused,
  listRefusals,
  notRelatedTo,
  pointWords,
  refuseCompletion,
  refusePair,
  refuseSpelling,
  reloadRefusals,
  type ReviewPoint,
} from './refusals';

beforeEach(() => forgetAllRefusals());

const point = (text: string, more: Partial<ReviewPoint> = {}): ReviewPoint => ({
  noteId: 'n',
  recordingId: 'r',
  point: 'missed',
  offsetMs: 60_000,
  words: pointWords(text),
  ...more,
});

describe('refusals', () => {
  it('stops one kind of suggestion for one pair, either way round, and survives a relaunch', () => {
    refusePair('link', 'a', 'b');
    reloadRefusals();
    expect(isPairRefused('link', 'b', 'a')).toBe(true);
    expect(isPairRefused('link', 'a', 'c')).toBe(false);
    expect(notRelatedTo('a').size).toBe(0);
    refusePair('related', 'a', 'c');
    expect([...notRelatedTo('c')]).toEqual(['a']);
  });

  it('knows a skipped point again in other words, and not its neighbour', () => {
    const skipped = point('Demand becomes more elastic in the long run.');
    expect(
      isSamePoint(
        skipped,
        point('In the long run, demand is more elastic', { offsetMs: 70_000 }),
      ),
    ).toBe(true);
    expect(isSamePoint(skipped, point('Insulin is the standard inelastic good'))).toBe(
      false,
    );
    expect(isSamePoint(skipped, { ...skipped, point: 'task' })).toBe(false);
    expect(isSamePoint(skipped, { ...skipped, offsetMs: 200_000 })).toBe(false);
    expect(isSamePoint(skipped, { ...skipped, recordingId: 'other' })).toBe(false);
  });

  it('stops a completion at the third Escape, and starts over once it is taken', () => {
    refuseCompletion('c', 'photon');
    refuseCompletion('c', 'photon');
    expect(isCompletionRefused('c', 'photon')).toBe(false);
    expect(listRefusals()).toEqual([]);
    refuseCompletion('c', 'photon');
    expect(isCompletionRefused('c', 'photon')).toBe(true);
    expect(isCompletionRefused('library', 'photon')).toBe(false);
    allowCompletion('c', 'photon');
    expect(isCompletionRefused('c', 'photon')).toBe(false);
  });

  it('forgets one, or everything', () => {
    refusePair('link', 'a', 'b');
    refuseSpelling('c', 'celles', 'cellules');
    expect(listRefusals().map(({ kind }) => kind)).toEqual(['link', 'spelling']);
    forgetRefusal(listRefusals()[0]!);
    expect(isPairRefused('link', 'a', 'b')).toBe(false);
    expect(isSpellingRefused('c', 'celles', 'cellules')).toBe(true);
    forgetAllRefusals();
    reloadRefusals();
    expect(listRefusals()).toEqual([]);
    expect(Object.keys(localStorage)).not.toContain('notabene.refusals.v1');
  });

  it('keeps the sound entries of a damaged store, and drops the oldest past its limit', () => {
    localStorage.setItem(
      'notabene.refusals.v1',
      JSON.stringify({ link: { 'a>b': { a: 'a', b: 'b' }, bad: { a: 3 } }, fix: 'no' }),
    );
    reloadRefusals();
    expect(listRefusals()).toHaveLength(1);
    for (let at = 0; at < 500; at += 1) refusePair('link', 'x', `n${at}`);
    expect(isPairRefused('link', 'a', 'b')).toBe(false);
    expect(isPairRefused('link', 'x', 'n499')).toBe(true);
  });
});
