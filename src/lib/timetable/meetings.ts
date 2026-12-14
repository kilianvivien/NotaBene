/**
 * A course's timetable, read (plan §4 items 1–2).
 *
 * Everything here is pure and works in **floating local time**: a meeting is
 * "Mondays at 10:00", never an instant, so a clock change moves nothing. A day
 * is a `YYYY-MM-DD` string in the student's own timezone (`localDay`), which
 * also makes `from`/`until`/`skip` comparable as strings.
 */
import {
  editMeetingJson,
  meetsOnJson,
  meetingsOnJson,
  currentMeetingIndex,
} from '@/lib/core';
import { localDay } from '@/lib/utils/calendar';
import { newId, type Course, type CourseMeeting } from '@/lib/schema';

export { localDay };

export const MINUTES_PER_DAY = 24 * 60;
/** How long before a meeting it counts as "now" for the sidebar line. */
export const NOW_LEAD_MINUTES = 10;
export function minutesToTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** `"10:30"` → `630`; `null` for anything an `<input type="time">` would not
 * produce. `"24:00"` is accepted as the end of the day. */
export function timeToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59) return null;
  const total = hours * 60 + minutes;
  return total <= MINUTES_PER_DAY ? total : null;
}

/** The day `YYYY-MM-DD` names, at local midnight. */
export function parseLocalDay(day: string): Date {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
}

/** A meeting as the editor starts one: one session today, 10:00 to 11:30.
 * Repeating weekly is a choice the student makes (`repeatWeekly`). */
export function createMeeting(today: Date = new Date()): CourseMeeting {
  return {
    id: newId(),
    title: null,
    weekdays: [today.getDay()],
    start: 10 * 60,
    end: 11 * 60 + 30,
    location: null,
    from: localDay(today),
    until: localDay(today),
    skip: [],
    templateId: null,
    importKey: null,
  };
}

/** Sorted, de-duplicated weekdays and skipped days, and a trimmed location
 * that is `null` when empty — so two edits that mean the same meeting store
 * the same bytes. */
export function normalizeMeeting(meeting: CourseMeeting): CourseMeeting {
  return JSON.parse(editMeetingJson(JSON.stringify(meeting)));
}

export function repeatsWeekly(meeting: CourseMeeting): boolean {
  return meeting.until > meeting.from;
}

/** Turn weekly repetition on (for a semester from the session's day) or off
 * (back to the one session). */
export function repeatWeekly(meeting: CourseMeeting, on: boolean): CourseMeeting {
  return JSON.parse(editMeetingJson(JSON.stringify(meeting), on));
}

/** Whether `meeting` takes place on `day` (a `YYYY-MM-DD`). */
export function meetsOn(meeting: CourseMeeting, day: string): boolean {
  return meetsOnJson(JSON.stringify(meeting), day);
}

/** One meeting on one day, with its start and end as instants. */
export interface MeetingOccurrence {
  course: Course;
  meeting: CourseMeeting;
  /** `YYYY-MM-DD` */
  day: string;
  startsAt: Date;
  endsAt: Date;
}

function occurrence(
  course: Course,
  meeting: CourseMeeting,
  day: string,
): MeetingOccurrence {
  const midnight = parseLocalDay(day);
  const at = (minutes: number) =>
    new Date(
      midnight.getFullYear(),
      midnight.getMonth(),
      midnight.getDate(),
      Math.floor(minutes / 60),
      minutes % 60,
    );
  return { course, meeting, day, startsAt: at(meeting.start), endsAt: at(meeting.end) };
}

/** Every meeting of every live course on `day`, in start order. */
export function meetingsOn(courses: readonly Course[], day: string): MeetingOccurrence[] {
  const matches: [number, number][] = JSON.parse(
    meetingsOnJson(JSON.stringify(courses), day),
  );
  return matches.map(([i, j]) => occurrence(courses[i]!, courses[i]!.meetings[j]!, day));
}

/**
 * The meeting in progress at `now`, or starting within `NOW_LEAD_MINUTES`.
 * When two overlap, the one already under way wins over the one about to
 * start, and the earlier start wins among those in progress — the student is
 * more likely still in the first room than already in the second.
 */
export function currentMeeting(
  courses: readonly Course[],
  now: Date = new Date(),
  leadMinutes = NOW_LEAD_MINUTES,
): MeetingOccurrence | null {
  const candidates = meetingsOn(courses, localDay(now));
  const times = candidates.map(({ startsAt, endsAt }) => [
    startsAt.getTime(),
    endsAt.getTime(),
  ]);
  const index = currentMeetingIndex(
    JSON.stringify(times),
    now.getTime(),
    leadMinutes * 60_000,
  );
  return index === undefined ? null : (candidates[index] ?? null);
}

/** `{meetingId}:{YYYY-MM-DD}` — what `Note.lectureKey` holds. */
export function lectureKey(meetingId: string, day: string): string {
  return `${meetingId}:${day}`;
}
