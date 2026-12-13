/**
 * Reading an iCalendar file into tasks — strictly, and bounded.
 *
 * An `.ics` is untrusted text from anywhere (§11): a university's Moodle, a
 * shared class calendar, a file someone emailed. The format is read by the
 * core (`notabene_core::ics`, plan §7 item 3): it checks the size and the
 * event count before anything is parsed, reads only `VEVENT` and `VTODO`,
 * caps every property, and maps a rule onto NotaBene's three recurrence
 * presets or says it cannot. What it hands back is wall-clock values; this
 * file turns them into instants, because that needs the machine's zone, or a
 * `TZID` only `Intl` can answer.
 *
 * Two halves, like the note importers: `parseIcs` reads, and the pure
 * `planCalendarImport` decides what each event would become — new, an update
 * to a task imported before, or unchanged — against the tasks already here.
 */
import {
  coreIcsDate,
  coreIcsDuration,
  coreIcsUnescape,
  coreMapRrule,
  coreReadIcs,
} from '@/lib/core';
import {
  anchorRecurrence,
  nextOccurrence,
  nextOccurrenceAfter,
} from '@/lib/tasks/recurrence';
import {
  ICS_READ_BOUNDS,
  IcsDateValueSchema,
  IcsReadSchema,
  MappedRruleSchema,
  MAX_ICS_BYTES,
  overBounds,
  type IcsDateValue,
  type ImportWarning,
  type Recurrence,
  type Task,
} from '@/lib/schema';

export { MAX_ICS_BYTES, MAX_ICS_EVENTS } from '@/lib/schema';
const MAX_TEXT = 10_000;

export class IcsRefusal extends Error {
  constructor(readonly code: 'tooLarge' | 'tooManyEvents' | 'notCalendar') {
    super(code);
    this.name = 'IcsRefusal';
  }
}

export interface IcsEvent {
  kind: 'event' | 'todo';
  uid: string;
  summary: string;
  description: string;
  /** ISO instant. For an all-day event, local midnight of its day. */
  start: string;
  allDay: boolean;
  /** Minutes between start and end; `null` when the event states no end. */
  durationMinutes: number | null;
  rrule: string | null;
  /** The series has exceptions (`EXDATE`/`RDATE`) NotaBene cannot hold. */
  exceptions: boolean;
  /** An override of one occurrence of another event's series. */
  overridesOccurrence: boolean;
  /** How long before `start` the first alarm fires, in milliseconds. */
  alarmBeforeMs: number | null;
  completed: boolean;
  /** What a timetable import reads (plan §4 item 1); a task import ignores
   * them. `CATEGORIES` is where a school's export names the course. */
  location: string | null;
  categories: string[];
  /** `STATUS:CANCELLED` — a session that was called off. */
  cancelled: boolean;
  /** `EXDATE` values, as ISO instants: the occurrences a series leaves out. */
  exdates: string[];
}

export interface IcsParse {
  events: IcsEvent[];
  /** Components that are not events or to-dos, and events without a date. */
  skipped: { summary: string; reason: 'noDate' | 'unsupported' }[];
  warnings: ImportWarning[];
}

function warn(warnings: ImportWarning[], code: string): void {
  const existing = warnings.find((warning) => warning.code === code);
  if (existing) existing.count += 1;
  else warnings.push({ code, count: 1 });
}

/** §3.3.11 in reverse. */
export function unescapeText(value: string): string {
  return coreIcsUnescape(value);
}

/** The offset of `timeZone` from UTC at `instant`, in milliseconds. */
function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - instant;
}

/**
 * A date as the core read it, as an ISO instant.
 *
 * `Z` is UTC; a `TZID` is converted through `Intl`; a bare date-time is
 * floating and read as local time; a date alone is all-day, at local midnight
 * — which is how NotaBene stores a due day with no time.
 */
function resolveIcsDate(
  date: IcsDateValue,
  warnings: ImportWarning[],
): { iso: string; allDay: boolean } {
  const month = date.month - 1;
  if (date.kind === 'date') {
    return { iso: new Date(date.year, month, date.day).toISOString(), allDay: true };
  }
  const fields = [
    date.year,
    month,
    date.day,
    date.hour,
    date.minute,
    date.second,
  ] as const;
  if (date.kind === 'utc') {
    return { iso: new Date(Date.UTC(...fields)).toISOString(), allDay: false };
  }
  if (date.kind === 'zoned' && date.tzid) {
    try {
      const wall = Date.UTC(...fields);
      // Two passes, so a wall time near a clock change lands on the offset in
      // force at that moment rather than the one a few hours earlier.
      let instant = wall - zoneOffset(wall, date.tzid);
      instant = wall - zoneOffset(instant, date.tzid);
      return { iso: new Date(instant).toISOString(), allDay: false };
    } catch {
      // A Windows zone name such as "Romance Standard Time" is not one `Intl`
      // knows. Local time is the nearest honest reading, and it is said.
      warn(warnings, 'unknownTimezone');
    }
  }
  return { iso: new Date(...fields).toISOString(), allDay: false };
}

/** An iCalendar date or date-time, as an ISO instant. */
export function parseIcsDate(
  value: string,
  params: Record<string, string>,
  warnings: ImportWarning[] = [],
): { iso: string; allDay: boolean } | null {
  const date = IcsDateValueSchema.nullable().parse(
    coreIcsDate(value, params.VALUE, params.TZID),
  );
  return date ? resolveIcsDate(date, warnings) : null;
}

/** `P1W`, `-PT15M`, `P1DT2H30M`, in milliseconds. */
export function parseIcsDuration(value: string): number | null {
  return coreIcsDuration(value);
}

export function parseIcs(text: string): IcsParse {
  // UTF-8 is never shorter than UTF-16, so a string this long is too large
  // before it is copied into the core, which measures the rest exactly.
  if (text.length > MAX_ICS_BYTES) throw new IcsRefusal('tooLarge');
  const raw = coreReadIcs(text);
  const tooLarge = overBounds(raw, ICS_READ_BOUNDS);
  if (tooLarge) throw new Error(`calendar reader: ${tooLarge}`);
  const read = IcsReadSchema.parse(raw);
  if (!read.ok) throw new IcsRefusal(read.refusal);

  // Each date is resolved in the order the reader used to meet it, so a
  // zone `Intl` does not know is counted once per date that names it.
  const warnings: ImportWarning[] = [];
  const events = read.value.events.map((component): IcsEvent => {
    const start = resolveIcsDate(component.start, warnings);
    let durationMinutes: number | null = null;
    if (component.end) {
      const end = resolveIcsDate(component.end, warnings);
      durationMinutes = (Date.parse(end.iso) - Date.parse(start.iso)) / 60_000;
    } else if (component.durationMs !== null) {
      durationMinutes = component.durationMs / 60_000;
    }

    let alarmBeforeMs: number | null = null;
    const alarm = component.alarm;
    if (alarm?.kind === 'at') {
      const at = resolveIcsDate(alarm.at, warnings);
      alarmBeforeMs = Date.parse(start.iso) - Date.parse(at.iso);
    } else if (alarm) {
      const fromEnd = alarm.relatedEnd && durationMinutes ? durationMinutes * 60_000 : 0;
      alarmBeforeMs = -(alarm.offsetMs + fromEnd);
    }

    return {
      kind: component.kind,
      uid: component.uid || `${component.summary}|${start.iso}`,
      summary: component.summary,
      description: component.description,
      start: start.iso,
      allDay: start.allDay,
      durationMinutes,
      rrule: component.rrule,
      exceptions: component.exceptions,
      overridesOccurrence: component.overridesOccurrence,
      alarmBeforeMs,
      completed: component.completed,
      location: component.location,
      categories: component.categories,
      cancelled: component.cancelled,
      exdates: component.exdates
        .map((date) => resolveIcsDate(date, warnings).iso)
        .slice(0, 1_000),
    };
  });

  return { events, skipped: read.value.skipped, warnings };
}

// ---------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------

export interface MappedRule {
  /** The rule as a NotaBene preset, when its shape fits one. */
  recurrence: Recurrence | null;
  /**
   * `exact`: it repeats in NotaBene exactly as in the calendar.
   * `simplified`: the shape fits, but the series ends or has exceptions, which
   * a single rolling task cannot hold — it imports as its next occurrence.
   * `unsupported`: the shape does not fit; it imports as its first date.
   */
  fidelity: 'exact' | 'simplified' | 'unsupported';
  until: string | null;
  count: number | null;
}

/** The core maps the rule's shape; anchoring it to `start` is the recurrence
 * engine's, which runs in local time. */
export function mapRrule(rrule: string, start: string): MappedRule {
  const mapped = MappedRruleSchema.parse(coreMapRrule(rrule));
  // The core's `monthDay` is `Number()` of the rule's text, as it always was.
  const recurrence = mapped.recurrence as Recurrence | null;
  return {
    recurrence: recurrence ? (anchorRecurrence(recurrence, start) ?? recurrence) : null,
    fidelity: mapped.fidelity,
    until: mapped.until ? resolveIcsDate(mapped.until, []).iso : null,
    count: mapped.count,
  };
}

/** The first occurrence of a finite series at or after `now`, or `null` when
 * the series has already ended. Bounded, because a hostile file could ask for
 * a daily rule from the year 1900. */
function nextInFiniteSeries(
  start: string,
  mapped: MappedRule,
  now: string,
): string | null {
  if (!mapped.recurrence) return null;
  let candidate = start;
  for (let index = 0; index < 5_000; index += 1) {
    if (mapped.count !== null && index >= mapped.count) return null;
    if (mapped.until && candidate > mapped.until) return null;
    if (candidate >= now) return candidate;
    candidate = nextOccurrence(candidate, mapped.recurrence);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

/** What a deadline looks like in a calendar, as opposed to a class meeting:
 * a to-do, an all-day entry, a zero-length moment, or a title that says so.
 * Moodle writes "… is due" at the deadline with no duration; Canvas makes
 * assignments all-day. A timetable is timed, recurring, and an hour long. */
const DEADLINE_WORDS =
  /(?:^|[^\p{L}\p{N}_])(due|deadline|assignment|homework|submission|submit|quiz|exam|test|closes|devoir|rendu|à rendre|échéance|remise|examen|partiel|contrôle|dm)(?![\p{L}\p{N}_])/iu;

export function looksLikeDeadline(event: IcsEvent): boolean {
  return (
    event.kind === 'todo' ||
    event.allDay ||
    event.durationMinutes === null ||
    event.durationMinutes <= 5 ||
    DEADLINE_WORDS.test(event.summary)
  );
}

export interface PlannedCalendarTask {
  event: IcsEvent;
  importKey: string;
  /** The task this event updates, when it was imported (or exported) before. */
  existingId: string | null;
  title: string;
  details: string;
  dueAt: string;
  remindAt: string | null;
  recurrence: Recurrence | null;
  fidelity: MappedRule['fidelity'] | 'single';
  deadline: boolean;
  /** Its date is before today. */
  past: boolean;
  status: 'new' | 'changed' | 'unchanged';
}

export interface CalendarPlan {
  tasks: PlannedCalendarTask[];
  skipped: IcsParse['skipped'];
  warnings: ImportWarning[];
  /** Occurrence overrides, which a single rolling task has nowhere to put. */
  overrides: number;
}

/** `task-{id}@notabene` — a UID NotaBene wrote itself, mapping straight back. */
const OWN_UID = /^task-(.+)@notabene$/;

function sameRecurrence(a: Recurrence | null, b: Recurrence | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function planCalendarImport(
  parse: IcsParse,
  existing: readonly Task[],
  now: string = new Date().toISOString(),
): CalendarPlan {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.toISOString();

  const byKey = new Map<string, Task>();
  const byId = new Map<string, Task>();
  for (const task of existing) {
    byId.set(task.id, task);
    if (task.importKey && !task.trashedAt && !byKey.has(task.importKey))
      byKey.set(task.importKey, task);
  }

  const tasks: PlannedCalendarTask[] = [];
  let overrides = 0;
  const seen = new Set<string>();
  for (const event of parse.events) {
    if (event.overridesOccurrence) {
      overrides += 1;
      continue;
    }
    // One task per UID; a calendar that repeats one is describing one thing.
    if (seen.has(event.uid)) continue;
    seen.add(event.uid);

    let dueAt = event.start;
    let recurrence: Recurrence | null = null;
    let fidelity: PlannedCalendarTask['fidelity'] = 'single';
    if (event.rrule) {
      const mapped = mapRrule(event.rrule, event.start);
      if (mapped.fidelity === 'exact' && !event.exceptions && mapped.recurrence) {
        recurrence = mapped.recurrence;
        fidelity = 'exact';
        // The task stands for the series, so it is due on the next occurrence.
        if (dueAt < today) dueAt = nextOccurrenceAfter(dueAt, recurrence, today);
      } else if (mapped.recurrence) {
        fidelity = 'simplified';
        dueAt = nextInFiniteSeries(event.start, mapped, today) ?? event.start;
      } else {
        fidelity = 'unsupported';
      }
    }

    const ownId = OWN_UID.exec(event.uid)?.[1];
    const importKey = `ics:${event.uid}`;
    const match = (ownId ? byId.get(ownId) : undefined) ?? byKey.get(importKey) ?? null;
    const title = event.summary.trim().slice(0, 500) || 'Untitled';
    const details = event.description.slice(0, MAX_TEXT);
    const remindAt =
      event.alarmBeforeMs !== null
        ? new Date(Date.parse(dueAt) - event.alarmBeforeMs).toISOString()
        : null;

    let status: PlannedCalendarTask['status'] = 'new';
    if (match) {
      status =
        match.title === title &&
        match.details === details &&
        match.dueAt === dueAt &&
        match.remindAt === remindAt &&
        sameRecurrence(match.recurrence, recurrence)
          ? 'unchanged'
          : 'changed';
    }

    tasks.push({
      event,
      importKey,
      existingId: match?.id ?? null,
      title,
      details,
      dueAt,
      remindAt,
      recurrence,
      fidelity,
      deadline: looksLikeDeadline(event),
      past: dueAt < today,
      status,
    });
  }

  tasks.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  return { tasks, skipped: parse.skipped, warnings: parse.warnings, overrides };
}

export interface CalendarFilter {
  /** Deadline-looking events only (the default), or everything. */
  which: 'deadlines' | 'all';
  includePast: boolean;
}

/** Which planned tasks the student's filter keeps. Unchanged ones are kept in
 * the count but never written. */
export function selectCalendarTasks(
  plan: CalendarPlan,
  filter: CalendarFilter,
): PlannedCalendarTask[] {
  return plan.tasks.filter(
    (task) =>
      (filter.which === 'all' || task.deadline || task.existingId !== null) &&
      (filter.includePast || !task.past || task.recurrence !== null),
  );
}
