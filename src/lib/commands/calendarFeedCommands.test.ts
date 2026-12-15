import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { library, secrets, web } from '@/lib/adapters';
import { memoryLibraryAdapter } from '@/lib/adapters/library/memoryLibraryAdapter';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { createCourse } from '@/lib/schema';
import {
  applyCalendarFeedCommand,
  calendarFeeds,
  checkCalendarFeedsCommand,
  clearCalendarFeedsCommand,
  feedChanges,
  refreshCalendarFeedCommand,
  subscribeCalendarCommand,
  unsubscribeCalendarCommand,
} from './calendarFeedCommands';

const url = 'https://school.example/export?token=private';
function body(day: string, status = 'CONFIRMED') {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:reading@school',
    'SUMMARY:Reading',
    'DESCRIPTION:' + url,
    'DTSTART:' + day + 'T100000',
    'DTEND:' + day + 'T110000',
    'STATUS:' + status,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
const fetchCalendar = vi.fn(async (_url: string) => body('20990310'));
beforeEach(() => {
  memoryLibraryAdapter.reset();
  useLibraryAccessStore.setState({
    status: {
      libraryDir: '/fixture',
      readOnly: false,
      newerLibrary: false,
      lockOwner: null,
    },
  });
  web.fetchCalendar = fetchCalendar;
});
afterEach(async () => {
  await clearCalendarFeedsCommand();
  delete web.fetchCalendar;
  fetchCalendar.mockClear();
});

it('isolates private addresses, checks on launch and refuses to replay stale plans', async () => {
  const review = await subscribeCalendarCommand(url, 'tasks', null);
  expect(JSON.stringify(localStorage)).not.toContain('private');
  expect(await checkCalendarFeedsCommand()).toEqual({ changed: true, failed: false });
  expect(await library.listTasks({ scope: 'all' })).toHaveLength(0);
  expect((await applyCalendarFeedCommand(review)).ok).toBe(true);
  await expect(applyCalendarFeedCommand(review)).rejects.toThrow();
  expect(feedChanges(await refreshCalendarFeedCommand(review.feed))).toHaveLength(0);
  expect(JSON.stringify(await library.exportLibrary())).not.toContain('private');
  await unsubscribeCalendarCommand(review.feed);
  expect(calendarFeeds()).toHaveLength(0);
  expect(await secrets.get('calendar.' + review.feed.id)).toBeNull();
  expect(await library.listTasks({ scope: 'all' })).toHaveLength(1);
});

it('requires review before moving or cancelling a session and preserves lecture notes', async () => {
  await memoryLibraryAdapter.upsertCourse(createCourse({ id: 'c', name: 'Seminar' }));
  const note = memoryLibraryAdapter.seedNote({ title: 'Original', courseId: 'c' });
  const review = await subscribeCalendarCommand(url, 'timetable', 'c');
  expect((await applyCalendarFeedCommand(review)).ok).toBe(true);
  const meetings = async () => (await library.listCourses())[0]!.meetings;
  const first = (await meetings())[0]!;
  fetchCalendar.mockResolvedValueOnce(body('20990311'));
  const change = await refreshCalendarFeedCommand(review.feed);
  expect(feedChanges(change)[0]?.status).toBe('changed');
  expect((await meetings())[0]).toEqual(first);
  expect((await applyCalendarFeedCommand(change)).ok).toBe(true);
  expect((await meetings())[0]).toMatchObject({ id: first.id, from: '2099-03-11' });
  fetchCalendar.mockResolvedValueOnce(body('20990311', 'CANCELLED'));
  const cancelled = await refreshCalendarFeedCommand(review.feed);
  expect(feedChanges(cancelled)[0]?.status).toBe('cancelled');
  expect(await meetings()).toHaveLength(1);
  expect((await applyCalendarFeedCommand(cancelled)).ok).toBe(true);
  expect(await meetings()).toHaveLength(0);
  expect(await library.getNote(note.id)).toEqual(note);
});

it('does not store failed or insecure subscriptions', async () => {
  await expect(
    subscribeCalendarCommand('http://example.org', 'tasks', null),
  ).rejects.toThrow();
  expect(fetchCalendar).not.toHaveBeenCalled();
  fetchCalendar.mockResolvedValueOnce('<html>');
  await expect(subscribeCalendarCommand(url, 'tasks', null)).rejects.toThrow();
  expect(calendarFeeds()).toEqual([]);
});

it('filters a mixed school feed and refuses to overwrite a task edited during review', async () => {
  fetchCalendar.mockResolvedValueOnce(body('20990310'));
  const empty = await subscribeCalendarCommand(url, 'deadlines', null);
  expect(feedChanges(empty)).toHaveLength(0);
  fetchCalendar.mockResolvedValueOnce(
    body('20990310').replace('Reading', 'Essay deadline'),
  );
  const review = await refreshCalendarFeedCommand(empty.feed);
  expect(feedChanges(review)).toHaveLength(1);
  expect((await applyCalendarFeedCommand(review)).ok).toBe(true);
  fetchCalendar.mockResolvedValueOnce(
    body('20990311').replace('Reading', 'Essay deadline'),
  );
  const update = await refreshCalendarFeedCommand(empty.feed);
  const [task] = await library.listTasks({ scope: 'all' });
  await memoryLibraryAdapter.upsertTask({ ...task!, title: 'Edited by hand' });
  await expect(applyCalendarFeedCommand(update)).rejects.toThrow('refresh required');
  expect((await library.getTask(task!.id))?.title).toBe('Edited by hand');
});
