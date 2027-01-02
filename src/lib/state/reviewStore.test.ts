import { beforeEach, expect, it, vi } from 'vitest';
import * as commands from '@/lib/commands';
import type { LectureReview } from '@/lib/commands';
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
