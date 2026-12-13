/**
 * What the core's calendar reader and writers hand back (plan §7 item 3).
 *
 * Not library data — nothing here is stored, and `SCHEMA_VERSION` does not
 * move. It is a contract because the reader's output is derived from an
 * untrusted file, and crosses from WASM into the commands that write tasks
 * and timetables: it is parsed here before anything reads it, the same as
 * any other boundary.
 */
import { z } from 'zod';
import type { Bounds } from './bounds';

/** A term's worth of calendars is well under this. */
export const MAX_ICS_BYTES = 5 * 1024 * 1024;
export const MAX_ICS_EVENTS = 5_000;

/**
 * The reader's output for a file within `MAX_ICS_BYTES`. Every entry of any
 * list costs the file at least a byte, and every value at most a few, so
 * these refuse nothing a file the reader accepts can produce.
 */
export const ICS_READ_BOUNDS: Bounds = {
  items: MAX_ICS_BYTES,
  values: 16 * MAX_ICS_BYTES,
  depth: 8,
};

const count = z.number().int().nonnegative();

/** An iCalendar date or date-time as written, with the zone it was written
 * in. The fields are the file's digits, unvalidated, as a `Date` takes them. */
export const IcsDateValueSchema = z.object({
  kind: z.enum(['date', 'utc', 'floating', 'zoned']),
  year: count,
  month: count,
  day: count,
  hour: count,
  minute: count,
  second: count,
  tzid: z.string().nullable(),
});
export type IcsDateValue = z.infer<typeof IcsDateValueSchema>;

export const IcsAlarmValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('at'), at: IcsDateValueSchema }),
  z.object({ kind: z.literal('offset'), offsetMs: z.number(), relatedEnd: z.boolean() }),
]);

export const IcsComponentSchema = z.object({
  kind: z.enum(['event', 'todo']),
  uid: z.string().max(500),
  summary: z.string().max(500),
  description: z.string().max(10_000),
  start: IcsDateValueSchema,
  end: IcsDateValueSchema.nullable(),
  durationMs: z.number().nullable(),
  rrule: z.string().nullable(),
  exceptions: z.boolean(),
  overridesOccurrence: z.boolean(),
  alarm: IcsAlarmValueSchema.nullable(),
  completed: z.boolean(),
  location: z.string().min(1).max(500).nullable(),
  categories: z.array(z.string().min(1).max(200)),
  cancelled: z.boolean(),
  exdates: z.array(IcsDateValueSchema),
});
export type IcsComponent = z.infer<typeof IcsComponentSchema>;

export const IcsReadSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    value: z.object({
      events: z.array(IcsComponentSchema),
      skipped: z.array(
        z.object({ summary: z.string(), reason: z.enum(['noDate', 'unsupported']) }),
      ),
    }),
  }),
  z.object({
    ok: z.literal(false),
    refusal: z.enum(['tooLarge', 'tooManyEvents', 'notCalendar']),
  }),
]);

/** An `RRULE` mapped onto a recurrence preset, before it is anchored. Its
 * numbers are `Number()`'s, as the rule wrote them. */
export const MappedRruleSchema = z.object({
  recurrence: z
    .object({
      freq: z.enum(['daily', 'weekly', 'monthly']),
      interval: z.number().int().min(1).max(52),
      weekdays: z.array(z.number().int().min(0).max(6)).max(7),
      monthDay: z.number().nullable(),
    })
    .nullable(),
  fidelity: z.enum(['exact', 'simplified', 'unsupported']),
  until: IcsDateValueSchema.nullable(),
  count: z.number().nullable(),
});

/** One event read as a timetable session: the meeting it would be, without
 * the id the planner gives it, or why it is not one. Checked again by
 * `CourseMeetingSchema` when the timetable is written, as before. */
export const TimetableSessionSchema = z.union([
  z.object({
    meeting: z.object({
      title: z.string().max(300).nullable(),
      start: z.number(),
      end: z.number(),
      location: z.string().nullable(),
      from: z.string(),
      until: z.string(),
      weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      skip: z.array(z.string()),
      templateId: z.null(),
      importKey: z.string().max(2_000),
    }),
  }),
  z.object({
    skip: z.enum([
      'override',
      'allDay',
      'noEnd',
      'deadline',
      'multiDay',
      'unsupportedRepeat',
    ]),
  }),
]);

export const TimetableSessionsSchema = z.array(TimetableSessionSchema);

export const CalendarExportSchema = z.object({
  ics: z.string(),
  exported: count,
  withoutDueDate: count,
});

export const TimetableExportSchema = z.object({
  ics: z.string(),
  exported: count,
});

/** Machine-local subscription. The address itself only lives in SecretsAdapter. */
export const CalendarFeedSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  kind: z.enum(['tasks', 'deadlines', 'timetable']),
  courseId: z.string().min(1).nullable(),
});
export type CalendarFeed = z.infer<typeof CalendarFeedSchema>;
export const CalendarFeedsSchema = z.array(CalendarFeedSchema).max(32);
