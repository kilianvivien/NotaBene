//! `TaskTimeArg`: a task time as a client can actually know it.
//!
//! An instant with an offset is taken as given; a bare date is local
//! midnight, which is how NotaBene spells all-day; a time with no offset is
//! local. Every form is written as a UTC instant, so stored due dates compare
//! as instants when compared as text. The local forms follow JavaScript's
//! `new Date(y, m, d, h, min, s)` exactly, because the webview handler does
//! and the two answer the same call: out-of-range fields roll over, a time in
//! the spring gap takes the offset from before it, and a time that happens
//! twice in autumn is the first of the two.
use std::sync::LazyLock;

use chrono::{Datelike, Duration, LocalResult, NaiveDate, NaiveDateTime, Offset, TimeZone};
use regex::Regex;
use serde_json::{json, Value};

use super::arguments::{is_datetime, utc_millis, DATETIME_PATTERN};

const DATE_PATTERN: &str = r"^\d{4}-\d{2}-\d{2}$";
const LOCAL_PATTERN: &str = r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$";

/// The issue Zod reports for a value, or the instant it stands for.
pub(super) fn task_time(value: &str, path: Value) -> Result<String, Value> {
    static DATE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(&format!("(?-u){DATE_PATTERN}")).expect("a valid pattern"));
    static LOCAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(&format!("(?-u){LOCAL_PATTERN}")).expect("a valid pattern"));

    if is_datetime(value) {
        // Zod's pattern passed it; chrono refusing it would be a gap between
        // the two, and is reported rather than stored as given.
        return utc_millis(value).ok_or_else(|| not_real(value, path));
    }
    if DATE.is_match(value) || LOCAL.is_match(value) {
        return local_instant(value).ok_or_else(|| not_real(value, path));
    }
    let regex = |pattern: &str| {
        json!([{
            "origin":"string", "code":"invalid_format", "format":"regex",
            "pattern":format!("/{pattern}/"), "path":[],
            "message":format!("Invalid string: must match pattern /{pattern}/"),
        }])
    };
    Err(json!({
        "code":"invalid_union",
        "errors":[
            [{
                "origin":"string", "code":"invalid_format", "format":"datetime",
                "pattern":DATETIME_PATTERN, "path":[], "message":"Invalid ISO datetime",
            }],
            regex(DATE_PATTERN),
            regex(LOCAL_PATTERN),
        ],
        "path":path, "message":"Invalid input",
    }))
}

fn not_real(value: &str, path: Value) -> Value {
    json!({"code":"custom", "message":format!("{value} is not a real date"), "path":path})
}

/// `new Date(year, month - 1, day, hours, minutes, floor(seconds))` in the
/// machine's zone, refused when the day or month it lands on is not the one
/// written (JavaScript rolls 30 February into March rather than refusing it).
fn local_instant(value: &str) -> Option<String> {
    local_instant_in(&chrono::Local, value)
}

fn local_instant_in<Tz: TimeZone>(zone: &Tz, value: &str) -> Option<String> {
    let (day, time) = value.split_once('T').unwrap_or((value, "00:00"));
    let mut date = day.split('-').map(|part| part.parse::<i64>().ok());
    let (year, month, date) = (date.next()??, date.next()??, date.next()??);
    let mut clock = time.split(':');
    let hours: i64 = clock.next()?.parse().ok()?;
    let minutes: i64 = clock.next()?.parse().ok()?;
    let seconds: i64 = match clock.next() {
        Some(seconds) => seconds.parse::<f64>().ok()?.floor() as i64,
        None => 0,
    };
    // JavaScript's two-digit year rule applies to `new Date(y, …)` too.
    let year = if (0..=99).contains(&year) {
        year + 1900
    } else {
        year
    };

    // Month arithmetic first, as `MakeDay` does, then everything else as a
    // count of days and seconds from the first of that month.
    let months = year * 12 + month - 1;
    let first = NaiveDate::from_ymd_opt(
        i32::try_from(months.div_euclid(12)).ok()?,
        u32::try_from(months.rem_euclid(12) + 1).ok()?,
        1,
    )?;
    let wall: NaiveDateTime = first.and_hms_opt(0, 0, 0)?
        + Duration::days(date - 1)
        + Duration::hours(hours)
        + Duration::minutes(minutes)
        + Duration::seconds(seconds);

    let instant = match zone.from_local_datetime(&wall) {
        LocalResult::Single(instant) => instant,
        // Twice in autumn: the first of the two, as ECMAScript specifies.
        LocalResult::Ambiguous(first, second) => first.min(second),
        // In the spring gap: the offset from before the change.
        LocalResult::None => {
            let offset = (1..=96).find_map(|step| {
                match zone.from_local_datetime(&(wall - Duration::minutes(15 * step))) {
                    LocalResult::Single(before) => Some(before.offset().fix()),
                    LocalResult::Ambiguous(_, later) => Some(later.offset().fix()),
                    LocalResult::None => None,
                }
            })?;
            offset
                .from_local_datetime(&wall)
                .single()?
                .with_timezone(zone)
        }
    };
    // The day and month checks read the instant back, as `getDate` does.
    let local = instant.naive_local();
    if i64::from(local.day()) != date || i64::from(local.month()) != month {
        return None;
    }
    Some(
        instant
            .to_utc()
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_zones_roll_over_as_javascript_does() {
        let paris_winter = chrono::FixedOffset::east_opt(3600).unwrap();
        let at = |value| local_instant_in(&paris_winter, value);
        assert_eq!(at("2026-01-05").unwrap(), "2026-01-04T23:00:00.000Z");
        assert_eq!(at("2026-01-05T10:75").unwrap(), "2026-01-05T10:15:00.000Z");
        assert_eq!(
            at("2026-01-05T10:00:30.9").unwrap(),
            "2026-01-05T09:00:30.000Z"
        );
        for bad in ["2026-02-30", "2026-13-01", "2026-01-00", "2026-01-05T24:00"] {
            assert_eq!(at(bad), None, "{bad}");
        }
    }
}
