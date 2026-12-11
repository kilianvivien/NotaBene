/**
 * Golden output of the calendar reader and writers, recorded from the
 * TypeScript implementation before the rules moved to `notabene-core`
 * (plan §7 item 3). Every zone below runs the same corpus: the reader's
 * instants and the writers' floating times depend on the machine's zone, and
 * the port must agree with the old code in each of them, byte for byte.
 *
 * One entry was changed on purpose with the move: a duration too long to be
 * a finite number (`P999…D`) now reads as no duration. The TypeScript gave
 * `Infinity`, which JSON cannot carry and which threw a `RangeError` once it
 * reached an alarm's reminder time.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  durationBefore,
  escapeText,
  foldLine,
  recurrenceToRrule,
  tasksToIcs,
  timetableToIcs,
} from '@/lib/export/ics';
import {
  IcsRefusal,
  mapRrule,
  parseIcs,
  parseIcsDate,
  parseIcsDuration,
  planCalendarImport,
  unescapeText,
} from '@/lib/import/ics';
import { planTimetableImport } from '@/lib/import/timetable';
import { createCourse, createTask, type Course, type Task } from '@/lib/schema';

const ZONES = ['UTC', 'Europe/Paris', 'America/New_York', 'Pacific/Auckland'];

const wrap = (...lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n');

const CALENDARS: Record<string, string> = {
  moodle: wrap(
    'BEGIN:VEVENT',
    'UID:1234@moodle.example.edu',
    'SUMMARY:Essay 2\r\n  is due',
    'DESCRIPTION:Submit via the course page\\, as a PDF.',
    'DTSTART:20990310T225900Z',
    'DTEND:20990310T225900Z',
    'BEGIN:VALARM',
    'TRIGGER:-PT1H',
    'ACTION:DISPLAY',
    'END:VALARM',
    'END:VEVENT',
  ),
  lecture: wrap(
    'BEGIN:VEVENT',
    'UID:lecture@uni',
    'SUMMARY:Analysis I — lecture',
    'DTSTART;TZID=Europe/Paris:20260105T100000',
    'DTEND;TZID=Europe/Paris:20260105T120000',
    'RRULE:FREQ=WEEKLY;BYDAY=MO',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:lecture@uni',
    'SUMMARY:Analysis I — moved',
    'RECURRENCE-ID:20260112T100000',
    'DTSTART;TZID=Europe/Paris:20260113T100000',
    'DTEND;TZID=Europe/Paris:20260113T120000',
    'END:VEVENT',
  ),
  todos: wrap(
    'BEGIN:VTODO',
    'UID:t',
    'SUMMARY:Read ch. 3',
    'DUE;VALUE=DATE:20990401',
    'STATUS:COMPLETED',
    'END:VTODO',
    'BEGIN:VTODO',
    'UID:t2',
    'SUMMARY:Lab report',
    'DTSTART:20990402T080000',
    'DTEND:20990402T100000',
    'DURATION:PT2H30M',
    'COMPLETED:20990403T000000Z',
    'END:VTODO',
    'BEGIN:VEVENT',
    'UID:u',
    'SUMMARY:Floating',
    'END:VEVENT',
    'BEGIN:VJOURNAL',
    'END:VJOURNAL',
    'BEGIN:VFREEBUSY',
    'BEGIN:VEVENT',
    'DTSTART:20990101T000000',
    'END:VEVENT',
    'END:VFREEBUSY',
  ),
  alarms: wrap(
    'BEGIN:VEVENT',
    'UID:alarms',
    'SUMMARY:Exam',
    'DTSTART:20990601T090000',
    'DURATION:PT3H',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER;VALUE=DATE-TIME:2099060xT080000',
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER;RELATED=END:-PT30M',
    'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:alarm-at',
    'SUMMARY:Quiz',
    'DTSTART;TZID=America/Chicago:20990301T140000',
    'DTEND;TZID=America/Chicago:20990301T143000',
    'BEGIN:VALARM',
    'TRIGGER;VALUE=DATE-TIME:20990301T120000Z',
    'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:plus',
    'SUMMARY:Zero',
    'DTSTART:20990301T140000',
    'DURATION:+P',
    'BEGIN:VALARM',
    'TRIGGER:-P',
    'END:VALARM',
    'END:VEVENT',
  ),
  odd: [
    'begin:vcalendar',
    'Begin:VEvent',
    'uid:lower',
    'ſummary:Long s',
    'DTSTART;VALUE=DATE:20991231T101010',
    'DTEND;VALUE=DATE:21000102',
    'CATEGORIES:Droit\\, public,Langues, ,Économie',
    'CATEGORIES:Third',
    'LOCATION: Amphi ',
    'STATUS:cancelled',
    'EXDATE;TZID="Europe/Paris;x":20991231T101010,bad,21000107T101010',
    'EXDATE:21000114',
    'RDATE:21000120',
    'End:VEvent',
    'BEGIN:VEVENT',
    'DTSTART;TZID=Romance Standard Time:20990105T100000',
    'DTEND;TZID=Romance Standard Time:20990105T110000',
    'SUMMARY:Unknown zone',
    'END:VTODO',
    'BEGIN:VEVENT',
    'DTSTART;tzid=Europe/Paris;TZID=Asia/Tokyo:20990105T100000',
    'DTEND:20990105T110000',
    'SUMMARY;LANGUAGE=fr:Two zones',
    'UID:',
    'RRULE:  ',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:overflow',
    'SUMMARY:Overflow',
    'DTSTART:00501345T250000',
    'DTEND:00501345T260000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:nested',
    'SUMMARY:Nested',
    'DTSTART:20990105T100000',
    'BEGIN:X-THING',
    'SUMMARY:Inner',
    'END:X-THING',
    'END:VEVENT',
    'end:vcalendar',
  ].join('\r'),
  timetable: wrap(
    'BEGIN:VEVENT',
    'UID:a',
    'DTSTART:20261130T133000',
    'DTEND:20261130T143000',
    'SUMMARY:Conférence sur la corruption',
    'CATEGORIES:Parcours juridique',
    'LOCATION:Auditorium',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:late',
    'DTSTART:20261130T230000',
    'DTEND:20261201T000000',
    'SUMMARY:Late seminar',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:over',
    'DTSTART:20261130T230000',
    'DTEND:20261201T003000',
    'SUMMARY:Night seminar',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:w',
    'DTSTART:20260907T100000',
    'DTEND:20260907T113000',
    'SUMMARY:Droit',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261218T225959Z',
    'EXDATE;TZID=Europe/Paris:20261111T100000',
    'EXDATE:20261116T100000,20261111T100000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:count',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Counted',
    'RRULE:FREQ=WEEKLY;BYDAY=TU,TH,TH;COUNT=5',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:count-frac',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Fraction',
    'RRULE:FREQ=WEEKLY;COUNT=1.5',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:endless',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Endless',
    'RRULE:FREQ=WEEKLY',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:interval',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Fortnightly',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20261201',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:trailing',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Trailing',
    'RRULE:FREQ=WEEKLY;UNTIL=20261201;',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:badday',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Bad day',
    'RRULE:FREQ=WEEKLY;BYDAY=1MO;UNTIL=20261201',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:until-bad',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Bad until',
    'RRULE:FREQ=WEEKLY;UNTIL=2026',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:count-zero',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Zero count',
    'RRULE:FREQ=WEEKLY;COUNT=0;UNTIL=20261001',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:empty-byday',
    'DTSTART:20260910T080000',
    'DTEND:20260910T090000',
    'SUMMARY:Empty BYDAY',
    'RRULE:freq=weekly;byday=;until=20261001',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:allday',
    'DTSTART;VALUE=DATE:20261201',
    'DTEND;VALUE=DATE:20261202',
    'SUMMARY:Holiday',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:deadline',
    'DTSTART:20261201T090000',
    'DTEND:20261201T100000',
    'SUMMARY:Exam',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:negative',
    'DTSTART:20261201T090000',
    'DTEND:20261201T080000',
    'SUMMARY:Backwards',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:override',
    'RECURRENCE-ID:20261201T090000',
    'DTSTART:20261201T090000',
    'DTEND:20261201T100000',
    'SUMMARY:Moved',
    'END:VEVENT',
  ),
  long: wrap(
    'BEGIN:VEVENT',
    `UID:${'u'.repeat(600)}`,
    `SUMMARY:  ${'Théorème '.repeat(80)}`,
    `DESCRIPTION:${'a\\nb\\Nc\\\\d\\;e\\,f\\x '.repeat(1_200)}`,
    `LOCATION:${'L'.repeat(600)}`,
    `CATEGORIES:${'C'.repeat(300)}`,
    'DTSTART:20990105T100000',
    'DTEND:20990105T110000',
    'END:VEVENT',
  ),
  outside: [
    'BEGIN:VEVENT',
    'UID:before',
    'DTSTART:20990105T100000',
    'END:VEVENT',
    'BEGIN:VCALENDAR',
    'END:VCALENDAR',
    'BEGIN:VALARM',
    'TRIGGER:-PT5M',
    'END:VALARM',
  ].join('\n'),
};

const RULES = [
  'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH',
  'FREQ=WEEKLY;BYDAY=TH,TU,TU',
  'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1',
  'FREQ=MONTHLY;BYMONTHDAY=28,29,30;BYSETPOS=-1',
  'FREQ=MONTHLY;BYMONTHDAY=29,30;BYSETPOS=-1',
  'FREQ=MONTHLY;BYMONTHDAY=15',
  'FREQ=MONTHLY;BYMONTHDAY=1.5',
  'FREQ=MONTHLY;BYMONTHDAY=15;BYSETPOS=',
  'FREQ=MONTHLY;BYMONTHDAY=15;BYSETPOS=1',
  'FREQ=MONTHLY',
  'FREQ=DAILY;COUNT=5',
  'FREQ=DAILY;COUNT=',
  'FREQ=DAILY;COUNT=x',
  'FREQ=DAILY;UNTIL=20990101T000000Z',
  'FREQ=DAILY;UNTIL=bad',
  'FREQ=DAILY;INTERVAL=0x10',
  'FREQ=DAILY;INTERVAL= 3 ',
  'FREQ=DAILY;INTERVAL=53',
  'FREQ=DAILY;INTERVAL=',
  'FREQ=DAILY;INTERVAL=2.5',
  'freq=daily;wkst=mo',
  'FREQ=MONTHLY;BYDAY=1MO',
  'FREQ=DAILY;BYDAY=MO',
  'FREQ=YEARLY',
  'FREQ=WEEKLY;BYHOUR=9',
  'FREQ=WEEKLY;BYSETPOS=1',
  'FREQ=WEEKLY;BYDAY=',
  'FREQ=WEEKLY;X',
  'FREQ=WEEKLY;UNTIL=a=b',
  '',
];

const DATES: [string, Record<string, string>][] = [
  ['20260105T100000', { TZID: 'Europe/Paris' }],
  ['20260705T100000', { TZID: 'Europe/Paris' }],
  ['20260329T023000', { TZID: 'Europe/Paris' }],
  ['20261025T023000', { TZID: 'Europe/Paris' }],
  ['20260105T100000', { TZID: 'Romance Standard Time' }],
  ['20260105T100000', { TZID: '' }],
  ['20260331', { VALUE: 'DATE' }],
  ['20260331T120000Z', { VALUE: 'DATE' }],
  ['20260331T120000Z', {}],
  [' 20260331T120000 ', {}],
  ['20260331T1200', {}],
  ['00990101', {}],
  ['20261340', {}],
  ['２０２６0101', {}],
];

const DURATIONS = [
  '-PT15M',
  'P1W',
  'P1DT2H',
  'P',
  'PT',
  'P1DT',
  '+P',
  '-P',
  ' PT1H30M45S ',
  'P1W2D',
  'PT1H2H',
  `P${'9'.repeat(400)}D`,
  '1H',
];

const local = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) =>
  new Date(y, m - 1, d, h, mi, s).toISOString();

function tasks(): Task[] {
  const base = {
    createdAt: '2025-06-01T00:00:00.000Z',
    updatedAt: '2026-02-03T04:05:06.789Z',
  };
  return [
    createTask({
      ...base,
      id: 'timed',
      title: 'Problem set, week 4; part\\2',
      details: 'Line one\nLine two\r\nLine three\rend',
      dueAt: local(2026, 3, 10, 8),
      remindAt: local(2026, 3, 9, 20),
      courseId: 'c1',
    }),
    createTask({
      ...base,
      id: 'allday',
      title: 'Essay',
      details: '   ',
      dueAt: local(2026, 3, 31),
      remindAt: local(2026, 3, 31, 0, 0, 30),
      courseId: 'missing',
    }),
    createTask({
      ...base,
      id: 'child',
      title: 'Outline',
      parentId: 'p',
      dueAt: local(2026, 3, 1, 9, 15, 7),
      recurrence: { freq: 'daily', interval: 3, weekdays: [], monthDay: null },
      remindAt: local(2026, 3, 1, 9, 30),
    }),
    createTask({
      ...base,
      id: 'orphan',
      title: 'Orphan',
      parentId: 'gone',
      dueAt: local(2026, 12, 31, 23, 59, 59),
    }),
    createTask({
      ...base,
      id: 'weekly',
      title: 'Lab',
      dueAt: local(2026, 1, 31, 9),
      recurrence: { freq: 'weekly', interval: 2, weekdays: [4, 2, 4], monthDay: null },
      remindAt: local(2026, 1, 29, 7, 0, 1),
    }),
    createTask({
      ...base,
      id: 'monthly-31',
      title: 'Rent',
      dueAt: local(2026, 1, 31, 9),
      recurrence: { freq: 'monthly', interval: 1, weekdays: [], monthDay: 31 },
    }),
    createTask({
      ...base,
      id: 'monthly-anchor',
      title: 'Report',
      dueAt: local(2026, 1, 29),
      recurrence: { freq: 'monthly', interval: 2, weekdays: [], monthDay: null },
    }),
    createTask({
      ...base,
      id: 'monthly-15',
      title: 'Fees',
      dueAt: local(2026, 1, 15, 12),
      recurrence: { freq: 'monthly', interval: 1, weekdays: [], monthDay: 15 },
    }),
    createTask({
      ...base,
      id: 'weekly-empty',
      title: 'Gym',
      dueAt: local(2026, 1, 15, 12),
      recurrence: { freq: 'weekly', interval: 1, weekdays: [], monthDay: null },
    }),
    createTask({
      ...base,
      id: 'long',
      title: `${'Électromagnétisme '.repeat(9)}😀${'x'.repeat(70)}`,
      details: `${'é'.repeat(37)}a${'é'.repeat(80)}`,
      dueAt: local(2026, 5, 5, 5, 5),
      updatedAt: '2023-06-01T00:00:00.000Z',
    }),
    createTask({ ...base, id: 'undated', title: 'Someday' }),
    { ...createTask({ ...base, id: 'invalid', title: 'Invalid' }), dueAt: 'not a date' },
  ];
}

function courses(): Course[] {
  const meeting = {
    title: null,
    start: 10 * 60,
    end: 11 * 60 + 30,
    location: 'Amphi B, porte 3; aile\\nord',
    templateId: null,
    importKey: null,
  };
  return [
    createCourse({
      id: 'c1',
      name: 'Droit constitutionnel, L1',
      professor: 'Mme Dupont',
      updatedAt: '2026-08-01T10:00:00.000Z',
      meetings: [
        {
          ...meeting,
          id: 'm-1',
          weekdays: [3, 1, 3],
          from: '2026-09-03',
          until: '2026-12-18',
          skip: ['2026-11-11', '2026-11-12', '2026-09-02', '2027-01-04'],
        },
        {
          ...meeting,
          id: 'm-2',
          location: null,
          weekdays: [5],
          start: 0,
          end: 23 * 60 + 59,
          from: '2026-10-02',
          until: '2026-10-02',
          skip: [],
        },
        {
          ...meeting,
          id: 'm-never',
          weekdays: [0],
          from: '2026-10-05',
          until: '2026-10-09',
          skip: [],
        },
        {
          ...meeting,
          id: 'm-dst',
          weekdays: [0, 6],
          start: 2 * 60 + 30,
          end: 3 * 60 + 5,
          from: '2026-03-28',
          until: '2026-11-01',
          skip: ['2026-03-29', '2026-10-25'],
        },
      ],
    }),
    createCourse({
      id: 'c2',
      name: `${'Électromagnétisme '.repeat(6)}😀`,
      updatedAt: '2020-01-01T00:00:00.000Z',
      meetings: [],
    }),
  ];
}

function readable(run: () => unknown): unknown {
  try {
    return run();
  } catch (error) {
    if (error instanceof IcsRefusal) return { refusal: error.code };
    throw error;
  }
}

function stripIds(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value), (key, entry: unknown) =>
    key === 'id' ? '<id>' : entry,
  );
}

function corpus() {
  const now = local(2026, 9, 20, 12);
  const outputs: Record<string, unknown> = {};
  for (const [name, text] of Object.entries(CALENDARS)) {
    outputs[`parse:${name}`] = readable(() => {
      const parsed = parseIcs(text);
      return {
        parsed,
        tasks: planCalendarImport(parsed, [], now),
        timetable: stripIds(planTimetableImport(parsed, [])),
      };
    });
  }
  outputs.rules = RULES.map((rule) => [
    rule,
    mapRrule(rule, local(2026, 1, 31, 9)),
    mapRrule(rule, local(2026, 2, 28)),
  ]);
  outputs.dates = DATES.map(([value, params]) => {
    const warnings: { code: string; count: number }[] = [];
    return [value, params, parseIcsDate(value, params, warnings), warnings];
  });
  outputs.durations = DURATIONS.map((value) => [value, parseIcsDuration(value)]);
  outputs.unescape = ['a\\, b\\; c\\\\ d\\ne\\N\\x\\', '\\\\n'].map(unescapeText);
  outputs.escape = ['a,b;c\\d\ne\r\nf\rg', ''].map(escapeText);
  outputs.fold = [
    `SUMMARY:${'é'.repeat(60)}`,
    'x'.repeat(75),
    'x'.repeat(76),
    `${'x'.repeat(74)}😀${'y'.repeat(200)}`,
    '',
  ].map(foldLine);
  outputs.durationBefore = [
    15 * 60_000,
    26 * 3_600_000,
    0,
    -60_000,
    1_499,
    1_500,
    -2_500,
    90_061_000,
    Number.NaN,
  ].map(durationBefore);
  outputs.rrule = [
    { freq: 'daily', interval: 1, weekdays: [], monthDay: null },
    { freq: 'weekly', interval: 3, weekdays: [6, 0, 6], monthDay: null },
    { freq: 'monthly', interval: 1, weekdays: [], monthDay: null },
    { freq: 'monthly', interval: 1, weekdays: [], monthDay: 29 },
    { freq: 'monthly', interval: 1, weekdays: [], monthDay: 28 },
  ].map((rule) =>
    recurrenceToRrule(rule as Task['recurrence'] & {}, new Date(2026, 0, 30, 9)),
  );
  outputs.tasksIcs = tasksToIcs(tasks(), {
    parentTitles: new Map([
      ['p', 'Essay, draft'],
      ['gone', ''],
    ]),
    courseNames: new Map([['c1', 'Physique; ondes']]),
    calendarName: 'NotaBene, tasks',
    appVersion: '1.8.0',
  });
  outputs.tasksIcsBare = tasksToIcs(tasks().slice(0, 2));
  outputs.timetableIcs = timetableToIcs(courses(), {
    calendarName: 'Emploi du temps',
    appVersion: '1.8.0',
  });
  outputs.timetableIcsBare = timetableToIcs([]);
  outputs.roundTrip = readable(() =>
    planCalendarImport(parseIcs(tasksToIcs(tasks()).ics), tasks(), local(2026, 1, 1)),
  );
  outputs.timetableRoundTrip = stripIds(
    planTimetableImport(parseIcs(timetableToIcs(courses()).ics), courses()),
  );
  return outputs;
}

describe('the calendar rules, against their golden output', () => {
  const original = process.env.TZ;
  afterAll(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  for (const zone of ZONES) {
    it(`agree in ${zone}`, () => {
      process.env.TZ = zone;
      expect(corpus()).toMatchSnapshot();
    });
  }

  it('refuses what is not a calendar, too large, or too many events', () => {
    expect(readable(() => parseIcs('hello'))).toEqual({ refusal: 'notCalendar' });
    expect(readable(() => parseIcs(wrap('x'.repeat(5 * 1024 * 1024))))).toEqual({
      refusal: 'tooLarge',
    });
    expect(readable(() => parseIcs(wrap('é'.repeat(5 * 1024 * 1024 - 10_000))))).toEqual({
      refusal: 'tooLarge',
    });
    expect(readable(() => parseIcs(`x\n${'BEGIN:VEVENT\n'.repeat(6_000)}`))).toEqual({
      refusal: 'notCalendar',
    });
    expect(
      readable(() => parseIcs(wrap(...Array(5_001).fill('begin:vtodo \t')))),
    ).toEqual({ refusal: 'tooManyEvents' });
    expect(
      readable(() => parseIcs(wrap(...Array(5_001).fill('BEGIN:VEVENT x')))),
    ).not.toEqual({ refusal: 'tooManyEvents' });
  });
});
