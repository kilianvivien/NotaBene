//! iCalendar (RFC 5545): reading a calendar file and writing tasks and
//! timetables as one (plan §7 item 3).
//!
//! Everything here works in **floating local values** — a day, minutes past
//! midnight, a wall-clock date-time with the zone it was written in — and
//! never in instants. Which instant a wall-clock time is depends on the
//! machine's zone, or on a `TZID` the zone database has to answer, and the
//! core has neither: the webview resolves them with `Date` and `Intl`
//! (`src/lib/import/ics.ts`), and hands the writers wall-clock fields it read
//! the same way. So there is one implementation of the format, and the
//! timezone arithmetic stays where the timezone is.
//!
//! The rules were moved from TypeScript with their JavaScript semantics:
//! `trim` is JavaScript's whitespace, `Number()` is `string_to_number`, and a
//! `Date` built from fields normalises them as `new Date(y, m, d)` does.

pub mod read;
pub mod session;
pub mod write;

pub use read::{
    map_rrule, parse_ics, parse_ics_date, parse_ics_duration, unescape_text, weekly_series,
    IcsAlarm, IcsComponent, IcsDate, IcsDateKind, IcsKind, IcsRead, IcsRefusal, IcsSkipped,
    MappedRrule, RruleFidelity, RruleRecurrence, WeeklySeries, MAX_ICS_BYTES, MAX_ICS_EVENTS,
};
pub use session::{read_session, read_sessions, SessionEvent, SessionRead};
pub use write::{
    duration_before, escape_text, fold_line, recurrence_to_rrule, tasks_to_ics, timetable_to_ics,
    CalendarExport, CalendarOptions, CalendarTask, LocalDateTime, RecurrenceRule, TimetableCourse,
    TimetableExport, TimetableMeeting,
};

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's
/// `days_from_civil`). `month` is 1–12.
pub(crate) fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let month_index = (month + 9) % 12;
    let day_of_year = (153 * month_index + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// `(year, month 1–12, day)` of a day count from 1970-01-01.
pub(crate) fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// 0 = Sunday … 6 = Saturday, as `Date.prototype.getDay`.
pub(crate) fn weekday(days: i64) -> i64 {
    (days + 4).rem_euclid(7)
}

/// `localDay`: `2026-09-07`, the year unpadded as `getFullYear()` prints it.
pub(crate) fn format_day(days: i64) -> String {
    let (year, month, day) = civil_from_days(days);
    format!("{year}-{month:02}-{day:02}")
}

/// The most days either side of 1970 a `Date` holds (±8.64e15 ms).
const MAX_DATE_DAYS: f64 = 100_000_000.0;

/// `new Date(year, monthIndex, day)` as a day count: two-digit years are the
/// 1900s, a month or day out of range rolls over, and anything `Date` would
/// call invalid is `None`.
pub(crate) fn local_date(year: f64, month_index: f64, day: f64) -> Option<i64> {
    if !(year.is_finite() && month_index.is_finite() && day.is_finite()) {
        return None;
    }
    let year = year.trunc();
    let year = if (0.0..=99.0).contains(&year) {
        1900.0 + year
    } else {
        year
    };
    let month_index = month_index.trunc();
    let day = day.trunc();
    if year.abs() > 400_000.0 || month_index.abs() > 5_000_000.0 || day.abs() > MAX_DATE_DAYS {
        return None;
    }
    let year = year as i64 + (month_index as i64).div_euclid(12);
    let month = (month_index as i64).rem_euclid(12) + 1;
    let days = days_from_civil(year, month, 1) + day as i64 - 1;
    (days.abs() as f64 <= MAX_DATE_DAYS).then_some(days)
}

/// `parseLocalDay`: `"2026-09-07"` split on `-` through `Number`, with the
/// missing parts defaulting as the destructuring does.
pub(crate) fn parse_local_day(day: &str) -> Option<i64> {
    let mut parts = day.split('-').map(crate::js::string_to_number);
    let year = parts.next().unwrap_or(0.0);
    let month = parts.next().unwrap_or(1.0);
    let date = parts.next().unwrap_or(1.0);
    local_date(year, month - 1.0, date)
}

/// `value.slice(0, max)` in UTF-16 code units. A surrogate pair the cut
/// would split is left out whole: JavaScript would keep a lone half, which no
/// later boundary accepts.
pub(crate) fn slice_utf16(value: &str, max: usize) -> &str {
    let mut units = 0;
    for (index, character) in value.char_indices() {
        units += character.len_utf16();
        if units > max {
            return &value[..index];
        }
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates_round_trip() {
        for days in [-800_000, -1, 0, 1, 20_000, 2_932_896] {
            let (year, month, day) = civil_from_days(days);
            assert_eq!(days_from_civil(year, month, day), days);
        }
        assert_eq!(format_day(days_from_civil(2026, 9, 7)), "2026-09-07");
        assert_eq!(weekday(days_from_civil(2026, 9, 7)), 1);
    }

    #[test]
    fn local_dates_normalise_as_date_does() {
        assert_eq!(local_date(2026.0, 12.0, 1.0), local_date(2027.0, 0.0, 1.0));
        assert_eq!(local_date(2026.0, 0.0, 32.0), local_date(2026.0, 1.0, 1.0));
        assert_eq!(local_date(50.0, 0.0, 1.0), local_date(1950.0, 0.0, 1.0));
        assert_eq!(local_date(f64::NAN, 0.0, 1.0), None);
        assert_eq!(parse_local_day("2026-09"), local_date(2026.0, 8.0, 1.0));
        assert_eq!(parse_local_day("2026-x-01"), None);
    }

    #[test]
    fn slices_by_utf16_units_without_splitting_a_pair() {
        assert_eq!(slice_utf16("héllo", 2), "hé");
        assert_eq!(slice_utf16("a😀b", 2), "a");
        assert_eq!(slice_utf16("a😀b", 3), "a😀");
        assert_eq!(slice_utf16("abc", 10), "abc");
    }
}
