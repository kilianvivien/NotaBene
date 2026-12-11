//! Tasks and timetables as an iCalendar file, for Apple Calendar and
//! everything else.
//!
//! Decisions, each made with the feature (plan §19):
//!
//! - **`VEVENT`, not `VTODO`.** Apple Calendar shows events and ignores
//!   to-dos in an imported file, and Reminders does not import `.ics` at all.
//!   A task with a due time becomes a short event at that time; one due on a
//!   day (local midnight, which is how NotaBene stores "no time") becomes an
//!   all-day event.
//! - **Stable identity.** `UID:task-{id}@notabene`, with `SEQUENCE` and
//!   `DTSTAMP` from `updatedAt`, so importing a fresh export into Calendar
//!   updates the events it made last time instead of adding a second set.
//! - **Floating local time** — no `Z`, no `TZID` — because the recurrence
//!   engine runs in local time on purpose: an 08:00 task stays at 08:00 across
//!   a clock change, in Calendar too. The caller reads the wall-clock fields
//!   off its `Date`s; nothing here knows a zone.
//! - **The three recurrence presets map onto `RRULE` exactly**, including the
//!   monthly anchor: "the 31st, or the month's last day" is
//!   `BYMONTHDAY=28,29,30,31;BYSETPOS=-1`, which is what `nextOccurrence`
//!   does.
//!
//! No dependency: the format is line folding, escaping and CRLF.

use serde::{Deserialize, Serialize};

use super::{civil_from_days, days_from_civil, format_day, parse_local_day, weekday};
use crate::js::number_to_string;
use crate::unicode::js_trim;

const CRLF: &str = "\r\n";
/// How long a timed task is on the calendar. A deadline is a moment, but a
/// zero-length event is easy to miss in a week view.
const EVENT_MINUTES: u32 = 30;
/// `SEQUENCE` must grow with each revision; seconds since this epoch
/// (`Date.UTC(2024, 0, 1)`) do, and stay small enough for every client to
/// read as an integer.
const SEQUENCE_EPOCH_MS: f64 = 1_704_067_200_000.0;
const DAY_MS: f64 = 86_400_000.0;
const WEEKDAYS: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/// A wall-clock date-time, as `Date`'s local getters read it (month 1–12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDateTime {
    pub year: i64,
    pub month: i64,
    pub day: i64,
    pub hour: i64,
    pub minute: i64,
    pub second: i64,
}

/// A task's recurrence, as the library stores it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceRule {
    pub freq: String,
    pub interval: f64,
    pub weekdays: Vec<f64>,
    pub month_day: Option<f64>,
}

/// One task, with what the writer needs resolved by the caller.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarTask {
    pub id: String,
    pub title: String,
    /// The parent's title, so a subtask reads "Essay — Outline" in
    /// Calendar, where it has no parent to sit under.
    #[serde(default)]
    pub parent_title: Option<String>,
    /// A subtask's recurrence belongs to its parent and is not written.
    #[serde(default)]
    pub has_parent: bool,
    pub details: String,
    /// The course's name.
    #[serde(default)]
    pub category: Option<String>,
    /// `None` when the task has no due date a calendar can hold.
    pub due: Option<LocalDateTime>,
    /// `updatedAt` in milliseconds since the epoch; `None` when it is not a
    /// date.
    pub updated: Option<f64>,
    #[serde(default)]
    pub recurrence: Option<RecurrenceRule>,
    /// How long before the due time the reminder is, when there is one.
    #[serde(default)]
    pub remind_before_ms: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarOptions {
    #[serde(default)]
    pub calendar_name: Option<String>,
    #[serde(default)]
    pub app_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarExport {
    pub ics: String,
    pub exported: u32,
    /// Tasks left out because a calendar has nowhere to put them.
    pub without_due_date: u32,
}

/// One course meeting: floating local minutes and `YYYY-MM-DD` days.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimetableMeeting {
    pub id: String,
    pub weekdays: Vec<f64>,
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    pub location: Option<String>,
    pub from: String,
    pub until: String,
    #[serde(default)]
    pub skip: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimetableCourse {
    pub name: String,
    #[serde(default)]
    pub professor: Option<String>,
    /// `updatedAt` in milliseconds since the epoch.
    pub updated: Option<f64>,
    pub meetings: Vec<TimetableMeeting>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimetableExport {
    pub ics: String,
    pub exported: u32,
}

/// `,` `;` `\` and newlines, as RFC 5545 §3.3.11 escapes them.
pub fn escape_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars().peekable();
    while let Some(character) = chars.next() {
        match character {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push_str("\\n");
            }
            '\n' => out.push_str("\\n"),
            _ => out.push(character),
        }
    }
    out
}

/// Fold a content line at 75 octets, continuing with a space (§3.1).
///
/// Octets, not characters: "Théorème" is longer in UTF-8 than it looks, and
/// a fold must never split a multi-byte character.
pub fn fold_line(line: &str) -> String {
    let mut out = String::with_capacity(line.len() + line.len() / 25);
    let mut bytes = 0;
    // The first line may hold 75 octets; continuations 74, after their space.
    let mut limit = 75;
    for character in line.chars() {
        let size = character.len_utf8();
        if bytes + size > limit {
            out.push_str(CRLF);
            out.push(' ');
            bytes = size;
            limit = 74;
        } else {
            bytes += size;
        }
        out.push(character);
    }
    out
}

/// `String(value).padStart(2, '0')`.
fn pad(value: f64) -> String {
    let text = number_to_string(value);
    if text.len() < 2 {
        format!("0{text}")
    } else {
        text
    }
}

fn pad_int(value: i64) -> String {
    format!("{value:02}")
}

/// Floating local date-time: `20260131T090000`.
fn local_date_time(date: &LocalDateTime) -> String {
    format!(
        "{}{}{}T{}{}{}",
        date.year,
        pad_int(date.month),
        pad_int(date.day),
        pad_int(date.hour),
        pad_int(date.minute),
        pad_int(date.second)
    )
}

fn local_date(year: i64, month: i64, day: i64) -> String {
    format!("{year}{}{}", pad_int(month), pad_int(day))
}

/// UTC, for `DTSTAMP`, which the RFC requires in UTC. An invalid date writes
/// what JavaScript's getters gave it: `NaN` in every field.
fn utc_date_time(ms: Option<f64>) -> String {
    let Some(ms) = ms.filter(|ms| ms.is_finite()) else {
        return "NaNNaNNaNTNaNNaNNaNZ".to_owned();
    };
    let days = (ms / DAY_MS).floor();
    let of_day = ms - days * DAY_MS;
    let (year, month, day) = civil_from_days(days as i64);
    let seconds = (of_day / 1000.0).floor() as i64;
    format!(
        "{year}{}{}T{}{}{}Z",
        pad_int(month),
        pad_int(day),
        pad_int(seconds / 3_600),
        pad_int(seconds / 60 % 60),
        pad_int(seconds % 60)
    )
}

fn sequence(ms: Option<f64>) -> String {
    match ms.filter(|ms| ms.is_finite()) {
        Some(ms) => number_to_string(((ms - SEQUENCE_EPOCH_MS) / 1000.0).floor().max(0.0)),
        None => "NaN".to_owned(),
    }
}

/// `[...new Set(days)].sort((a, b) => a - b)` as `BYDAY` codes; a day that
/// names no weekday writes nothing, as `WEEKDAYS[day]` did.
fn by_day(days: &[f64]) -> String {
    let mut days: Vec<f64> = days.to_vec();
    days.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    days.dedup_by(|a, b| a == b || (a.is_nan() && b.is_nan()));
    days.iter()
        .map(|day| weekday_code(*day).unwrap_or(""))
        .collect::<Vec<_>>()
        .join(",")
}

fn weekday_code(day: f64) -> Option<&'static str> {
    (day.fract() == 0.0 && (0.0..=6.0).contains(&day)).then(|| WEEKDAYS[day as usize])
}

/// A recurrence preset as an `RRULE` value. `due_day` is the due date's day
/// of the month, the monthly anchor when the rule has none.
pub fn recurrence_to_rrule(rule: &RecurrenceRule, due_day: f64) -> String {
    let mut parts = vec![format!("FREQ={}", rule.freq.to_uppercase())];
    if rule.interval > 1.0 {
        parts.push(format!("INTERVAL={}", number_to_string(rule.interval)));
    }
    if rule.freq == "weekly" && !rule.weekdays.is_empty() {
        parts.push(format!("BYDAY={}", by_day(&rule.weekdays)));
    }
    if rule.freq == "monthly" {
        let day = rule.month_day.unwrap_or(due_day);
        if day > 28.0 {
            // "The 30th, or the last day of a shorter month": the last of the
            // listed days that the month actually has.
            let count = (day - 27.0).trunc() as i64;
            let days: Vec<String> = (0..count).map(|index| (28 + index).to_string()).collect();
            parts.push(format!("BYMONTHDAY={}", days.join(",")));
            parts.push("BYSETPOS=-1".to_owned());
        } else {
            parts.push(format!("BYMONTHDAY={}", number_to_string(day)));
        }
    }
    parts.join(";")
}

/// `-PT15M`, `-P1DT2H`, `PT0S` — a trigger relative to the event's start, so
/// the alert moves with the event when Calendar moves it.
pub fn duration_before(milliseconds: f64) -> String {
    let sign = if milliseconds > 0.0 { "-" } else { "" };
    let mut seconds = (milliseconds.abs() / 1000.0).round();
    if seconds == 0.0 || seconds.is_nan() {
        return "PT0S".to_owned();
    }
    let days = (seconds / 86_400.0).floor();
    seconds -= days * 86_400.0;
    let hours = (seconds / 3_600.0).floor();
    seconds -= hours * 3_600.0;
    let minutes = (seconds / 60.0).floor();
    seconds -= minutes * 60.0;
    let part = |value: f64, unit: &str| {
        if value != 0.0 && !value.is_nan() {
            format!("{}{unit}", number_to_string(value))
        } else {
            String::new()
        }
    };
    let time = format!(
        "{}{}{}",
        part(hours, "H"),
        part(minutes, "M"),
        part(seconds, "S")
    );
    let time = if time.is_empty() {
        time
    } else {
        format!("T{time}")
    };
    format!("{sign}P{}{time}", part(days, "D"))
}

fn header(options: &CalendarOptions) -> Vec<String> {
    let version = options
        .app_version
        .as_deref()
        .filter(|version| !version.is_empty())
        .map(|version| format!(" {version}"))
        .unwrap_or_default();
    let mut lines = vec![
        "BEGIN:VCALENDAR".to_owned(),
        "VERSION:2.0".to_owned(),
        format!("PRODID:-//NotaBene//NotaBene{version}//EN"),
        "CALSCALE:GREGORIAN".to_owned(),
        "METHOD:PUBLISH".to_owned(),
    ];
    if let Some(name) = options
        .calendar_name
        .as_deref()
        .filter(|name| !name.is_empty())
    {
        lines.push(format!("X-WR-CALNAME:{}", escape_text(name)));
    }
    lines
}

fn finish(mut lines: Vec<String>) -> String {
    lines.push("END:VCALENDAR".to_owned());
    let mut out = String::new();
    for line in lines {
        out.push_str(&fold_line(&line));
        out.push_str(CRLF);
    }
    out
}

fn non_empty(value: &Option<String>) -> Option<&str> {
    value.as_deref().filter(|value| !value.is_empty())
}

/// Tasks with a due date as events, in the order given.
pub fn tasks_to_ics(tasks: &[CalendarTask], options: &CalendarOptions) -> CalendarExport {
    let mut lines = header(options);
    let mut exported = 0;
    let mut without_due_date = 0;
    for task in tasks {
        let Some(due) = task.due else {
            without_due_date += 1;
            continue;
        };
        let title = match non_empty(&task.parent_title) {
            Some(parent) => format!("{parent} — {}", task.title),
            None => task.title.clone(),
        };
        let all_day = due.hour == 0 && due.minute == 0 && due.second == 0;

        lines.push("BEGIN:VEVENT".to_owned());
        lines.push(format!("UID:task-{}@notabene", task.id));
        lines.push(format!("DTSTAMP:{}", utc_date_time(task.updated)));
        lines.push(format!("SEQUENCE:{}", sequence(task.updated)));
        if all_day {
            let (year, month, day) =
                civil_from_days(days_from_civil(due.year, due.month, due.day) + 1);
            lines.push(format!(
                "DTSTART;VALUE=DATE:{}",
                local_date(due.year, due.month, due.day)
            ));
            lines.push(format!("DTEND;VALUE=DATE:{}", local_date(year, month, day)));
        } else {
            lines.push(format!("DTSTART:{}", local_date_time(&due)));
            lines.push(format!("DURATION:PT{EVENT_MINUTES}M"));
        }
        lines.push(format!("SUMMARY:{}", escape_text(&title)));
        if !js_trim(&task.details).is_empty() {
            lines.push(format!("DESCRIPTION:{}", escape_text(&task.details)));
        }
        if let Some(course) = non_empty(&task.category) {
            lines.push(format!("CATEGORIES:{}", escape_text(course)));
        }
        if let Some(rule) = task.recurrence.as_ref().filter(|_| !task.has_parent) {
            lines.push(format!(
                "RRULE:{}",
                recurrence_to_rrule(rule, due.day as f64)
            ));
        }
        if let Some(before) = task.remind_before_ms {
            lines.push("BEGIN:VALARM".to_owned());
            lines.push("ACTION:DISPLAY".to_owned());
            lines.push(format!("DESCRIPTION:{}", escape_text(&title)));
            lines.push(format!("TRIGGER:{}", duration_before(before)));
            lines.push("END:VALARM".to_owned());
        }
        lines.push("END:VEVENT".to_owned());
        exported += 1;
    }
    CalendarExport {
        ics: finish(lines),
        exported,
        without_due_date,
    }
}

/// A floating date-time on `day` at `minutes` past midnight.
fn day_at(day: &str, minutes: f64) -> String {
    format!(
        "{}T{}{}00",
        day.replace('-', ""),
        pad((minutes / 60.0).floor()),
        pad(minutes % 60.0)
    )
}

fn meets_on_weekday(weekdays: &[f64], day: i64) -> bool {
    let weekday = weekday(day) as f64;
    weekdays.iter().any(|candidate| *candidate == weekday)
}

/// The first day on or after `from` that the meeting actually meets. RFC 5545
/// counts `DTSTART` as an occurrence whether or not the rule would produce
/// it, so starting on the term's first day would put a Monday lecture on a
/// Thursday when term begins on a Thursday. A week without one means never.
fn first_meeting(meeting: &TimetableMeeting) -> Option<String> {
    // A skipped first day still starts the series here; its `EXDATE`
    // removes it.
    let from = parse_local_day(&meeting.from)?;
    for day in from..from + 7 {
        let formatted = format_day(day);
        if formatted.as_str() > meeting.until.as_str() {
            return None;
        }
        if meets_on_weekday(&meeting.weekdays, day) {
            return Some(formatted);
        }
    }
    None
}

/// `meetsOn` for a day the meeting does not skip.
fn meets_on(meeting: &TimetableMeeting, day: &str) -> bool {
    if day < meeting.from.as_str() || day > meeting.until.as_str() {
        return false;
    }
    parse_local_day(day).is_some_and(|parsed| meets_on_weekday(&meeting.weekdays, parsed))
}

/// The first `units` UTF-16 code units of an ASCII-or-not string.
fn prefix_utf16(value: &str, units: usize) -> &str {
    super::slice_utf16(value, units)
}

/// Course meetings as recurring events (plan §4 item 1), in the same
/// calendar dialect as tasks: floating local time, and a stable
/// `UID:meeting-{id}@notabene` with `SEQUENCE` from the course's
/// `updatedAt`, so a second export replaces the first in Calendar rather
/// than doubling it. Skipped days become `EXDATE`s at the meeting's own
/// time, as the RFC wants.
pub fn timetable_to_ics(courses: &[TimetableCourse], options: &CalendarOptions) -> TimetableExport {
    let mut lines = header(options);
    let mut exported = 0;
    for course in courses {
        for meeting in &course.meetings {
            let Some(first) = first_meeting(meeting) else {
                continue;
            };
            lines.push("BEGIN:VEVENT".to_owned());
            lines.push(format!("UID:meeting-{}@notabene", meeting.id));
            lines.push(format!("DTSTAMP:{}", utc_date_time(course.updated)));
            lines.push(format!("SEQUENCE:{}", sequence(course.updated)));
            lines.push(format!("DTSTART:{}", day_at(&first, meeting.start)));
            lines.push(format!("DTEND:{}", day_at(&first, meeting.end)));
            // A floating `DTSTART` needs a floating `UNTIL`; the last second of
            // the last day keeps a meeting on that day.
            lines.push(format!(
                "RRULE:FREQ=WEEKLY;BYDAY={};UNTIL={}235959",
                by_day(&meeting.weekdays),
                prefix_utf16(&day_at(&meeting.until, 0.0), 9)
            ));
            let skipped: Vec<String> = meeting
                .skip
                .iter()
                .filter(|day| meets_on(meeting, day))
                .map(|day| day_at(day, meeting.start))
                .collect();
            if !skipped.is_empty() {
                lines.push(format!("EXDATE:{}", skipped.join(",")));
            }
            lines.push(format!("SUMMARY:{}", escape_text(&course.name)));
            if let Some(location) = non_empty(&meeting.location) {
                lines.push(format!("LOCATION:{}", escape_text(location)));
            }
            if let Some(professor) = non_empty(&course.professor) {
                lines.push(format!("DESCRIPTION:{}", escape_text(professor)));
            }
            lines.push(format!("CATEGORIES:{}", escape_text(&course.name)));
            lines.push("END:VEVENT".to_owned());
            exported += 1;
        }
    }
    TimetableExport {
        ics: finish(lines),
        exported,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ics::read::{parse_ics, IcsDateKind};

    fn at(year: i64, month: i64, day: i64, hour: i64) -> LocalDateTime {
        LocalDateTime {
            year,
            month,
            day,
            hour,
            minute: 0,
            second: 0,
        }
    }

    fn task(id: &str, due: Option<LocalDateTime>) -> CalendarTask {
        CalendarTask {
            id: id.into(),
            title: "Problem set, week 4".into(),
            parent_title: None,
            has_parent: false,
            details: String::new(),
            category: None,
            due,
            updated: Some(1_770_091_506_789.0),
            recurrence: None,
            remind_before_ms: None,
        }
    }

    #[test]
    fn escapes_and_folds_at_75_octets() {
        assert_eq!(
            escape_text("a,b;c\\d\ne\r\nf\rg"),
            "a\\,b\\;c\\\\d\\ne\\nf\\ng"
        );
        let line = format!("SUMMARY:{}", "é".repeat(60));
        let folded = fold_line(&line);
        for part in folded.split("\r\n") {
            assert!(part.len() <= 75);
        }
        let joined: String = folded
            .split("\r\n")
            .enumerate()
            .map(|(index, part)| if index == 0 { part } else { &part[1..] })
            .collect();
        assert_eq!(joined, line);
        assert_eq!(fold_line(&"x".repeat(75)), "x".repeat(75));
    }

    #[test]
    fn writes_a_timed_task_as_a_floating_short_event() {
        let mut timed = task("abc", Some(at(2026, 3, 10, 8)));
        timed.remind_before_ms = Some(12.0 * 3_600_000.0);
        let export = tasks_to_ics(&[timed, task("none", None)], &CalendarOptions::default());
        assert_eq!((export.exported, export.without_due_date), (1, 1));
        assert!(export.ics.contains("UID:task-abc@notabene\r\n"));
        assert!(export.ics.contains("DTSTAMP:20260203T040506Z\r\n"));
        assert!(export
            .ics
            .contains("DTSTART:20260310T080000\r\nDURATION:PT30M\r\n"));
        assert!(export.ics.contains("SUMMARY:Problem set\\, week 4\r\n"));
        assert!(export.ics.contains("TRIGGER:-PT12H\r\n"));
        assert!(export.ics.ends_with("END:VCALENDAR\r\n"));
    }

    #[test]
    fn writes_midnight_as_an_all_day_event() {
        let export = tasks_to_ics(
            &[task("d", Some(at(2026, 12, 31, 0)))],
            &CalendarOptions::default(),
        );
        assert!(export
            .ics
            .contains("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n"));
    }

    #[test]
    fn maps_the_presets_and_formats_alarm_offsets() {
        let rule = |freq: &str, weekdays: Vec<f64>, month_day: Option<f64>| RecurrenceRule {
            freq: freq.into(),
            interval: 2.0,
            weekdays,
            month_day,
        };
        assert_eq!(
            recurrence_to_rrule(&rule("weekly", vec![4.0, 2.0, 4.0], None), 31.0),
            "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH"
        );
        assert_eq!(
            recurrence_to_rrule(&rule("monthly", vec![], None), 31.0),
            "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"
        );
        assert_eq!(
            recurrence_to_rrule(&rule("monthly", vec![], Some(15.0)), 31.0),
            "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=15"
        );
        assert_eq!(duration_before(15.0 * 60_000.0), "-PT15M");
        assert_eq!(duration_before(26.0 * 3_600_000.0), "-P1DT2H");
        assert_eq!(duration_before(0.0), "PT0S");
        assert_eq!(duration_before(f64::NAN), "PT0S");
        assert_eq!(duration_before(-60_000.0), "PT1M");
        assert_eq!(duration_before(1_500.0), "-PT2S");
    }

    #[test]
    fn writes_a_meeting_from_the_first_day_it_meets() {
        let course = TimetableCourse {
            name: "Droit constitutionnel".into(),
            professor: Some("Mme Dupont".into()),
            updated: Some(0.0),
            meetings: vec![TimetableMeeting {
                id: "m-1".into(),
                weekdays: vec![3.0, 1.0],
                start: 600.0,
                end: 690.0,
                location: Some("Amphi B".into()),
                // A Thursday.
                from: "2026-09-03".into(),
                until: "2026-12-18".into(),
                skip: vec!["2026-11-11".into(), "2026-11-12".into()],
            }],
        };
        let export = timetable_to_ics(&[course], &CalendarOptions::default());
        let lines: Vec<&str> = export.ics.split("\r\n").collect();
        assert_eq!(export.exported, 1);
        for expected in [
            "UID:meeting-m-1@notabene",
            "DTSTART:20260907T100000",
            "DTEND:20260907T113000",
            "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261218T235959",
            "EXDATE:20261111T100000",
            "DESCRIPTION:Mme Dupont",
            "SEQUENCE:0",
        ] {
            assert!(lines.contains(&expected), "{expected}");
        }
        // And reads back as the reader sees it: floating, weekly, ending.
        let read = parse_ics(&export.ics).unwrap();
        assert_eq!(read.events[0].start.kind, IcsDateKind::Floating);
        assert_eq!(read.events[0].exdates.len(), 1);
    }
}
