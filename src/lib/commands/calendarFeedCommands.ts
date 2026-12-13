import { library, secrets, web } from '@/lib/adapters';
import { parseIcs, planCalendarImport, selectCalendarTasks } from '@/lib/import/ics';
import { planTimetableImport, type GroupChoice } from '@/lib/import/timetable';
import {
  CalendarFeedsSchema,
  overBounds,
  MAX_ICS_BYTES,
  newId,
  type CalendarFeed,
} from '@/lib/schema';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import {
  applyCalendarImportCommand,
  applyTimetableImportCommand,
} from './calendarCommands';

function storageKey() {
  const status = useLibraryAccessStore.getState().status;
  if (!status || status.readOnly) throw new Error('library unavailable');
  return 'notabene.calendar.' + status.libraryDir;
}
const secretKey = (feed: CalendarFeed) => 'calendar.' + feed.id;

export function calendarFeeds(): CalendarFeed[] {
  const value = localStorage.getItem(storageKey());
  if (!value) return [];
  if (value.length > 65536) throw new Error('invalid subscriptions');
  const raw: unknown = JSON.parse(value);
  if (overBounds(raw, { depth: 3, items: 32, values: 160 }))
    throw new Error('invalid subscriptions');
  return CalendarFeedsSchema.parse(raw);
}

function forget(feed: CalendarFeed) {
  localStorage.setItem(
    storageKey(),
    JSON.stringify(calendarFeeds().filter((f) => f.id !== feed.id)),
  );
}

export async function unsubscribeCalendarCommand(feed: CalendarFeed) {
  await secrets.remove(secretKey(feed));
  forget(feed);
}

export async function clearCalendarFeedsCommand() {
  if (!web.fetchCalendar) return;
  const feeds = calendarFeeds();
  localStorage.removeItem(storageKey());
  await Promise.all(feeds.map((feed) => secrets.remove(secretKey(feed))));
}

async function download(url: string) {
  const address = new URL(url);
  if (
    !web.fetchCalendar ||
    address.protocol !== 'https:' ||
    address.username ||
    address.password ||
    url.length > 8192
  )
    throw new Error('invalid feed');
  const body = await web.fetchCalendar(address.href);
  if (body.length > MAX_ICS_BYTES) throw new Error('invalid feed');
  // A server can echo its private export URL in a description or UID.
  const text = body
    .replace(/\r?\n[ \t]/g, '')
    .replaceAll(url, '')
    .replaceAll(address.href, '');
  return parseIcs(text);
}

async function plan(feed: CalendarFeed, parsed: ReturnType<typeof parseIcs>) {
  const courses = await library.listCourses();
  if (feed.courseId && !courses.some((c) => c.id === feed.courseId && !c.archived))
    throw new Error('course unavailable');
  if (feed.kind !== 'timetable') {
    // A remote UID must never target a manually created task via our export convention.
    const existing = (await library.listTasks({ scope: 'all' })).filter((t) =>
      t.importKey?.startsWith('ics:'),
    );
    const tasks = selectCalendarTasks(
      planCalendarImport(
        {
          ...parsed,
          events: parsed.events.filter(
            (e) => !e.cancelled && !/^task-.+@notabene$/.test(e.uid),
          ),
        },
        existing,
      ),
      { which: feed.kind === 'deadlines' ? 'deadlines' : 'all', includePast: false },
    ).filter((task) => task.status !== 'unchanged');
    const byId = new Map(existing.map((task) => [task.id, task]));
    const previous = tasks.map((task) =>
      task.existingId ? byId.get(task.existingId) : undefined,
    );
    if (previous.some((task) => task && feed.courseId && task.courseId !== feed.courseId))
      throw new Error('different course');
    return { kind: 'tasks' as const, tasks, previous };
  }
  if (!feed.courseId) throw new Error('course required');
  const timetable = planTimetableImport(parsed, courses);
  const changes = timetable.groups
    .flatMap((group) => group.sessions)
    .filter((s) => s.status !== 'unchanged');
  if (changes.some((s) => s.existing && s.existing.courseId !== feed.courseId))
    throw new Error('different course');
  const meetings = new Map(
    courses.find((c) => c.id === feed.courseId)!.meetings.map((m) => [m.id, m]),
  );
  const previous = changes.map((change) =>
    change.existing ? meetings.get(change.existing.meetingId) : undefined,
  );
  return { kind: 'timetable' as const, timetable, changes, previous };
}

export async function subscribeCalendarCommand(
  url: string,
  kind: CalendarFeed['kind'],
  courseId: string | null,
) {
  const feed = { id: newId(), kind, courseId };
  const key = storageKey();
  const parsed = await download(url.trim());
  const preview = await plan(feed, parsed);
  if (!parsed.events.length) throw new Error('empty feed');
  await secrets.set(secretKey(feed), url.trim());
  try {
    if (storageKey() !== key) throw new Error('library changed');
    const feeds = CalendarFeedsSchema.parse([...calendarFeeds(), feed]);
    localStorage.setItem(key, JSON.stringify(feeds));
  } catch (error) {
    await secrets.remove(secretKey(feed));
    throw error;
  }
  return { feed, preview, parsed };
}

export async function refreshCalendarFeedCommand(feed: CalendarFeed) {
  const url = await secrets.get(secretKey(feed));
  if (!url) throw new Error('missing feed');
  const parsed = await download(url);
  return { feed, parsed, preview: await plan(feed, parsed) };
}
export type FeedReview = Awaited<ReturnType<typeof refreshCalendarFeedCommand>>;

export function feedChanges({ preview }: FeedReview) {
  return preview.kind === 'tasks' ? preview.tasks : preview.changes;
}

let applying = false;
export async function applyCalendarFeedCommand(review: FeedReview) {
  if (applying) throw new Error('busy');
  applying = true;
  try {
    const { feed, parsed } = review;
    if (!calendarFeeds().some((f) => f.id === feed.id)) throw new Error('removed feed');
    const fresh = await plan(feed, parsed);
    // New sessions have randomly minted IDs. Compare the changes by UID and content.
    const signature = (value: typeof fresh) =>
      JSON.stringify([
        value.previous,
        value.kind === 'tasks'
          ? value.tasks
          : value.changes.map((s) => ({
              ...s,
              meeting: { ...s.meeting, id: s.existing?.meetingId },
            })),
      ]);
    if (signature(fresh) !== signature(review.preview))
      throw new Error('refresh required');
    if (fresh.kind === 'tasks')
      return await applyCalendarImportCommand(fresh.tasks, { courseId: feed.courseId });
    const choices = new Map<string, GroupChoice>(
      fresh.timetable.groups.map((g) => [
        g.key,
        { kind: 'course', courseId: feed.courseId! },
      ]),
    );
    return await applyTimetableImportCommand(fresh.timetable, choices);
  } finally {
    applying = false;
  }
}

// Launch is read-only. Re-fetch on review so the student sees current dates,
// even when the laptop has been asleep since the launch check.
export async function checkCalendarFeedsCommand() {
  if (!web.fetchCalendar) return { changed: false, failed: false };
  let changed = false,
    failed = false;
  for (const feed of calendarFeeds()) {
    try {
      const result = await refreshCalendarFeedCommand(feed);
      if (feedChanges(result).length) changed = true;
    } catch {
      failed = true;
    }
  }
  return { changed, failed };
}
