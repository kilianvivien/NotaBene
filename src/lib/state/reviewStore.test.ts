import { beforeEach, expect, it, vi } from 'vitest';
import * as commands from '@/lib/commands';
import type { LectureReview } from '@/lib/commands';
import { forgetAllRefusals, listRefusals } from '@/lib/refusals/refusals';
import { useReviewStore } from './reviewStore';

const partial: LectureReview = {
  noteId: 'n',
  recordingId: 'r',
  transcript: { noteId: 'n', recordingId: 'r' },
  slidesUnread: 0,
  proposals: [{ kind: 'stressed', id: 'p1', offsetMs: 0, quote: 'On the exam' }],
  windows: 9,
  read: 1,
  unreadable: 0,
};

const store = () => useReviewStore.getState();
let finish: (result: Awaited<ReturnType<typeof commands.reviewLectureCommand>>) => void;
let land: (review: LectureReview) => void;

beforeEach(() => {
  vi.restoreAllMocks();
  forgetAllRefusals();
  store().cancel();
  store().dismiss();
  vi.spyOn(commands, 'reviewLectureCommand').mockImplementation((_, options) => {
    land = options!.onFindings!;
    return new Promise((resolve) => (finish = resolve));
  });
});

it('lets rows be decided on while the lecture is read, and written after', async () => {
  const apply = vi.spyOn(commands, 'applyReviewCommand');
  const running = store().start('n', 'r', 'Lecture');
  land(partial);
  store().decide('p1', 'accepted');
  await store().apply();
  expect(apply).not.toHaveBeenCalled();
  finish({ ok: true, value: { ...partial, read: 9 } });
  await running;
  expect(store()).toMatchObject({ status: 'ready', decisions: { p1: 'accepted' } });
});

it('keeps what had arrived on Stop, and ignores what comes later', async () => {
  const running = store().start('n', 'r', 'Lecture');
  land(partial);
  store().cancel();
  expect(store()).toMatchObject({ status: 'ready', review: { read: 1 } });
  land({ ...partial, read: 2 });
  finish({ ok: false, code: 'cancelled', message: '' });
  await running;
  expect(store()).toMatchObject({ status: 'ready', review: { read: 1 } });
});

it('keeps what had arrived when a later part fails, and says why', async () => {
  const running = store().start('n', 'r', 'Lecture');
  land(partial);
  finish({ ok: false, code: 'storage_failed', message: 'no connection' });
  await running;
  expect(store()).toMatchObject({
    status: 'ready',
    failure: { message: 'no connection' },
  });
});

it('goes back to nothing when stopped before the first row', () => {
  void store().start('n', 'r', 'Lecture');
  store().cancel();
  expect(store()).toMatchObject({ status: 'idle', review: null });
});

const two: LectureReview = {
  ...partial,
  proposals: [
    ...partial.proposals,
    { kind: 'stressed', id: 'p2', offsetMs: 90_000, quote: 'Boundary conditions' },
  ],
};

it('leaves out a point skipped in an earlier review, and says so', async () => {
  const first = store().start('n', 'r', 'Lecture');
  land(two);
  store().decide('p1', 'skipped');
  finish({ ok: true, value: { ...two, read: 9 } });
  await first;
  // Still there, where it can be taken back.
  expect(store().review!.proposals).toHaveLength(2);
  expect(store().refused).toBe(0);

  const second = store().start('n', 'r', 'Lecture');
  finish({ ok: true, value: two });
  await second;
  expect(store().review!.proposals.map(({ id }) => id)).toEqual(['p2']);
  expect(store().refused).toBe(1);
});

it('forgets a skip that is taken back or turned into an accept', () => {
  void store().start('n', 'r', 'Lecture');
  land(two);
  store().decide('p1', 'skipped');
  store().decide('p1', null);
  store().decide('p2', 'skipped');
  store().decide('p2', 'accepted');
  expect(listRefusals()).toEqual([]);
});
