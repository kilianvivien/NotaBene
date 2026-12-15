/**
 * A calendar file read as a timetable (plan §4 item 1). Pure: it plans, the
 * command writes.
 *
 * What a school's export actually looks like decided the shape (a real INSP
 * week from inscal, 2026-11-27): no `RRULE` at all, one event per session,
 * times in a `TZID`, the course in `CATEGORIES`, the session's own title in
 * `SUMMARY`, and called-off sessions kept with `STATUS:CANCELLED`. Students
 * re-import it every week. So:
 *
 * - **A session is a dated meeting** — `from === until`, one weekday. Weekly
 *   repetition is the exception, read only from a plain weekly `RRULE`.
 * - **Identity is the UID** (`ics:{UID}`), so next week's file adds its new
 *   sessions, updates moved ones, and removes cancelled ones, without
 *   touching anything the student typed.
 * - **Grouping is by category,** matched to a course by name. A group the
 *   student has not mapped is never written.
 *
 * Times become floating local minutes from the instant the parser produced —
 * the wall-clock time the student will live the lecture at. Reading an event
 * as a session is the core's (`notabene_core::ics::session`); planning it
 * against the courses already here is this file's.
 */
import type { IcsEvent, IcsParse } from './ics';
import { looksLikeDeadline } from './ics';
import { coreTimetableSessions, organizationPlanJson } from '@/lib/core';
import { fold } from '@/lib/search/fold';
import {
  ICS_READ_BOUNDS,
  overBounds,
  TimetableSessionsSchema,
  type Course,
  type CourseMeeting,
} from '@/lib/schema';
import { localDay } from '@/lib/utils/calendar';
import {
  newId,
  createCourse,
  COURSE_COLORS,
  CourseMeetingSchema,
  CourseSchema,
} from '@/lib/schema';
import type {
  OrganizationCommand,
  OrganizationPlan,
} from '@/lib/adapters/library/wire.generated';

export type TimetableSkipReason =
  'allDay' | 'noEnd' | 'multiDay' | 'deadline' | 'unsupportedRepeat' | 'override';

export interface PlannedSession {
  importKey: string;
  /** The meeting as it would be written, keeping the existing id on update. */
  meeting: CourseMeeting;
  /** The course and meeting this session already is, from an earlier import. */
  existing: { courseId: string; meetingId: string } | null;
  status: 'new' | 'changed' | 'unchanged' | 'cancelled';
}

export interface TimetableGroup {
  /** Folded category, or `''` for events with none. */
  key: string;
  /** The category as the file spells it; `null` for the uncategorised. */
  label: string | null;
  /** The course a name match suggests, or the course its sessions already
   * live in. `null` when the student has to choose. */
  suggestedCourseId: string | null;
  sessions: PlannedSession[];
}

export interface TimetablePlan {
  groups: TimetableGroup[];
  skipped: { summary: string; reason: TimetableSkipReason }[];
}

function minutesOf(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

type Read = { meeting: Omit<CourseMeeting, 'id'> } | { skip: TimetableSkipReason };

/** An event's wall-clock values in the student's zone: what the core reads a
 * session from. */
function clockOf(event: IcsEvent, durationMinutes: number) {
  const startsAt = new Date(event.start);
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
  const end = minutesOf(endsAt);
  return {
    day: localDay(startsAt),
    endDay: localDay(new Date(endsAt.getTime() - 1)),
    start: minutesOf(startsAt),
    end: Number.isNaN(end) ? null : end,
    skip: event.exdates.map((iso) => localDay(new Date(iso))),
  };
}

/**
 * Every event as a session, or why it is not one, read by the core in one
 * call (`notabene_core::ics::session`): a dated meeting by default, a weekly
 * series only from a plain weekly `RRULE` that ends, ending at 23:59 at the
 * latest. A deadline is a task, not a class — the task import keeps it.
 */
function readSessions(events: readonly IcsEvent[]): Read[] {
  const raw = coreTimetableSessions(
    events.map((event) => ({
      uid: event.uid,
      summary: event.summary,
      location: event.location,
      rrule: event.rrule,
      allDay: event.allDay,
      durationMinutes: event.durationMinutes,
      overridesOccurrence: event.overridesOccurrence,
      deadline: looksLikeDeadline(event),
      clock:
        event.durationMinutes !== null && event.durationMinutes > 0
          ? clockOf(event, event.durationMinutes)
          : null,
    })),
  );
  const tooLarge = overBounds(raw, ICS_READ_BOUNDS);
  if (tooLarge) throw new Error(`timetable reader: ${tooLarge}`);
  return TimetableSessionsSchema.parse(raw);
}

const sameMeeting = (a: Omit<CourseMeeting, 'id'>, b: CourseMeeting) =>
  a.title === b.title &&
  a.start === b.start &&
  a.end === b.end &&
  a.location === b.location &&
  a.from === b.from &&
  a.until === b.until &&
  JSON.stringify(a.weekdays) === JSON.stringify(b.weekdays) &&
  JSON.stringify(a.skip) === JSON.stringify(b.skip);

export function planTimetableImport(
  parse: IcsParse,
  courses: readonly Course[],
): TimetablePlan {
  const known = new Map<string, { course: Course; meeting: CourseMeeting }>();
  for (const course of courses) {
    for (const meeting of course.meetings) {
      if (meeting.importKey) known.set(meeting.importKey, { course, meeting });
    }
  }
  const byName = new Map(
    courses
      .filter((course) => !course.archived)
      .map((course) => [fold(course.name), course]),
  );

  const groups = new Map<string, TimetableGroup>();
  const skipped: TimetablePlan['skipped'] = [];
  const seen = new Set<string>();

  const reads = readSessions(parse.events);
  for (const [index, event] of parse.events.entries()) {
    if (event.kind !== 'event') continue;
    const importKey = `ics:${event.uid}`.slice(0, 2_000);
    if (seen.has(importKey)) continue;
    seen.add(importKey);
    const previous = known.get(importKey) ?? null;
    const label = event.categories[0] ?? null;
    const key = label ? fold(label) : '';

    let session: PlannedSession | null = null;
    if (event.cancelled) {
      // Only news when it cancels something already in the timetable.
      if (previous) {
        session = {
          importKey,
          meeting: previous.meeting,
          existing: { courseId: previous.course.id, meetingId: previous.meeting.id },
          status: 'cancelled',
        };
      }
    } else {
      const read = reads[index]!;
      if ('skip' in read) {
        skipped.push({ summary: event.summary, reason: read.skip });
      } else {
        session = {
          importKey,
          meeting: { ...read.meeting, id: previous?.meeting.id ?? newId() },
          existing: previous
            ? { courseId: previous.course.id, meetingId: previous.meeting.id }
            : null,
          status: !previous
            ? 'new'
            : sameMeeting(read.meeting, previous.meeting)
              ? 'unchanged'
              : 'changed',
        };
        // Keep what the student chose for this meeting by hand.
        if (previous) session.meeting.templateId = previous.meeting.templateId;
      }
    }
    if (!session) continue;

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        label,
        suggestedCourseId:
          previous?.course.id ?? (label ? byName.get(key)?.id : null) ?? null,
        sessions: [],
      };
      groups.set(key, group);
    }
    if (!group.suggestedCourseId && previous)
      group.suggestedCourseId = previous.course.id;
    group.sessions.push(session);
  }

  const ordered = [...groups.values()];
  for (const group of ordered) {
    group.sessions.sort(
      (a, b) =>
        a.meeting.from.localeCompare(b.meeting.from) || a.meeting.start - b.meeting.start,
    );
  }
  // Named groups first, alphabetically; the uncategorised last.
  ordered.sort((a, b) =>
    !a.label
      ? 1
      : !b.label
        ? -1
        : a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }),
  );
  return { groups: ordered, skipped };
}

/** How the student answered for one group in the preview. */
export type GroupChoice =
  { kind: 'course'; courseId: string } | { kind: 'new'; name: string } | { kind: 'skip' };

/** Preserve the preview's ids. Rust resolves them against the courses
 * present when the transaction begins. */
export function timetableCommand(
  plan: TimetablePlan,
  choices: ReadonlyMap<string, GroupChoice>,
): OrganizationCommand {
  return {
    kind: 'timetable',
    palette: [...COURSE_COLORS],
    groups: plan.groups.map((group) => {
      const choice = choices.get(group.key);
      return {
        target: choice?.kind === 'course' ? choice.courseId : null,
        create:
          choice?.kind === 'new'
            ? CourseSchema.parse(createCourse({ name: choice.name.trim().slice(0, 200) }))
            : null,
        sessions: group.sessions.map((session) => ({
          courseId: session.existing?.courseId ?? null,
          meetingId: session.existing?.meetingId ?? null,
          status: session.status,
          meeting: CourseMeetingSchema.parse(session.meeting),
        })),
      };
    }),
  };
}

/** Run the same command without writing for a timetable preview. */
export function applyTimetableChoices(
  plan: TimetablePlan,
  courses: readonly Course[],
  choices: ReadonlyMap<string, GroupChoice>,
) {
  const command = timetableCommand(plan, choices);
  const result: OrganizationPlan = JSON.parse(
    organizationPlanJson(
      JSON.stringify([command, courses, [], []]),
      new Date().toISOString(),
    ),
  );
  const meetings = new Map(courses.map((c) => [c.id, c.meetings]));
  for (const course of result.courses)
    meetings.set(course.id, CourseSchema.parse(course).meetings);
  return { meetings, ...result.timetable };
}
