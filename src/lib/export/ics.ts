/**
 * Tasks and timetables as an iCalendar file, for Apple Calendar and
 * everything else.
 *
 * The format is written by the core (`notabene_core::ics::write`, plan §7
 * item 3), where the decisions are recorded: `VEVENT`s rather than to-dos,
 * a stable `UID:task-{id}@notabene`, floating local time, and the three
 * recurrence presets mapped onto `RRULE` exactly. What stays here is what
 * needs the machine's zone: reading a due date's wall-clock fields off a
 * `Date`, which is also what decides that local midnight is all-day.
 */
import {
  coreIcsDurationBefore,
  coreIcsEscape,
  coreIcsFoldLine,
  coreRecurrenceToRrule,
  coreTasksToIcs,
  coreTimetableToIcs,
} from '@/lib/core';
import {
  CalendarExportSchema,
  TimetableExportSchema,
  type Course,
  type Recurrence,
  type Task,
} from '@/lib/schema';

/** `,` `;` `\` and newlines, as RFC 5545 §3.3.11 escapes them. */
export function escapeText(value: string): string {
  return coreIcsEscape(value);
}

/** Fold a content line at 75 octets, continuing with a space (§3.1). */
export function foldLine(line: string): string {
  return coreIcsFoldLine(line);
}

export function recurrenceToRrule(rule: Recurrence, dueAt: Date): string {
  return coreRecurrenceToRrule(rule, dueAt.getDate());
}

/** `-PT15M`, `-P1DT2H`, `PT0S` — a trigger relative to the event's start, so
 * the alert moves with the event when Calendar moves it. */
export function durationBefore(milliseconds: number): string {
  return coreIcsDurationBefore(milliseconds);
}

/** A `Date`'s local wall-clock fields: the floating time a calendar shows. */
function wallClock(date: Date) {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    second: date.getSeconds(),
  };
}

/** Milliseconds since the epoch, or `null` for a string that is no date. */
function epoch(iso: string): number | null {
  const time = new Date(iso).getTime();
  return Number.isNaN(time) ? null : time;
}

export interface CalendarExportOptions {
  /** Titles of parents, so a subtask reads "Essay — Outline" in Calendar,
   * where it has no parent to sit under. */
  parentTitles?: ReadonlyMap<string, string>;
  courseNames?: ReadonlyMap<string, string>;
  calendarName?: string;
  appVersion?: string;
}

export interface CalendarExport {
  ics: string;
  exported: number;
  /** Tasks left out because a calendar has nowhere to put them. */
  withoutDueDate: number;
}

export function tasksToIcs(
  tasks: readonly Task[],
  options: CalendarExportOptions = {},
): CalendarExport {
  const input = tasks.map((task) => {
    const due = task.dueAt ? new Date(task.dueAt) : null;
    const valid = due && !Number.isNaN(due.getTime()) ? due : null;
    let remindBeforeMs: number | null = null;
    if (valid && task.remindAt) {
      const before = valid.getTime() - new Date(task.remindAt).getTime();
      // A reminder that is no date wrote `PT0S`, as one at the due time does.
      remindBeforeMs = Number.isNaN(before) ? 0 : before;
    }
    return {
      id: task.id,
      title: task.title,
      parentTitle: task.parentId
        ? (options.parentTitles?.get(task.parentId) ?? null)
        : null,
      hasParent: Boolean(task.parentId),
      details: task.details,
      category: task.courseId ? (options.courseNames?.get(task.courseId) ?? null) : null,
      due: valid ? wallClock(valid) : null,
      updated: epoch(task.updatedAt),
      recurrence: task.recurrence,
      remindBeforeMs,
    };
  });
  return CalendarExportSchema.parse(
    coreTasksToIcs(input, {
      calendarName: options.calendarName ?? null,
      appVersion: options.appVersion ?? null,
    }),
  );
}

export interface TimetableExport {
  ics: string;
  exported: number;
}

/**
 * Course meetings as recurring events (plan §4 item 1), in the same calendar
 * dialect as tasks: floating local time, and a stable
 * `UID:meeting-{id}@notabene` with `SEQUENCE` from the course's `updatedAt`,
 * so a second export replaces the first in Calendar rather than doubling it.
 * Meetings are already floating — days and minutes — so they go as they are.
 */
export function timetableToIcs(
  courses: readonly Course[],
  options: { calendarName?: string; appVersion?: string } = {},
): TimetableExport {
  const input = courses.map((course) => ({
    name: course.name,
    professor: course.professor ?? null,
    updated: epoch(course.updatedAt),
    meetings: course.meetings.map((meeting) => ({
      id: meeting.id,
      weekdays: meeting.weekdays,
      start: meeting.start,
      end: meeting.end,
      location: meeting.location,
      from: meeting.from,
      until: meeting.until,
      skip: meeting.skip,
    })),
  }));
  return TimetableExportSchema.parse(
    coreTimetableToIcs(input, {
      calendarName: options.calendarName ?? null,
      appVersion: options.appVersion ?? null,
    }),
  );
}
