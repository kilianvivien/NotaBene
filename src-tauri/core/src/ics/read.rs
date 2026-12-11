//! Reading an iCalendar file — strictly, and bounded.
//!
//! An `.ics` is untrusted text from anywhere: a university's Moodle, a shared
//! class calendar, a file someone emailed. So the size and the event count
//! are checked before anything is parsed, only `VEVENT` and `VTODO` are read,
//! every text property is length-capped, and nothing is approximated
//! silently: a rule that does not fit NotaBene's three recurrence presets
//! comes back as unsupported, and the caller says so.
//!
//! Dates come back as written — wall-clock fields and the zone they were
//! written in — because resolving them to instants needs the machine's zone
//! or the zone database (see the module above).

use serde::Serialize;

use super::{format_day, parse_local_day, slice_utf16, weekday};
use crate::js::string_to_number;
use crate::unicode::{is_js_whitespace, js_trim};

/// A term's worth of calendars is well under this.
pub const MAX_ICS_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_ICS_EVENTS: usize = 5_000;
const MAX_TEXT: usize = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IcsRefusal {
    TooLarge,
    TooManyEvents,
    NotCalendar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IcsDateKind {
    /// A day with no time: all-day, at local midnight.
    Date,
    /// `Z`: an instant.
    Utc,
    /// No zone: the reader's own wall clock.
    Floating,
    /// A `TZID` the caller resolves through the zone database.
    Zoned,
}

/// An iCalendar date or date-time as written: `20260131T090000` with its
/// zone. The fields are the digits, unvalidated — a `Date` rolls a 13th
/// month into the next year, and the caller builds one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcsDate {
    pub kind: IcsDateKind,
    pub year: u32,
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    pub tzid: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IcsKind {
    Event,
    Todo,
}

/// The first alarm with a trigger that reads.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum IcsAlarm {
    /// `TRIGGER;VALUE=DATE-TIME:…`
    #[serde(rename_all = "camelCase")]
    At { at: IcsDate },
    /// A duration from the start, or from the end with `RELATED=END`.
    #[serde(rename_all = "camelCase")]
    Offset { offset_ms: f64, related_end: bool },
}

/// One `VEVENT` or `VTODO`, before its dates are instants.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcsComponent {
    pub kind: IcsKind,
    /// Empty when the file gives none; the caller falls back to the summary
    /// and the start, which needs the start as an instant.
    pub uid: String,
    pub summary: String,
    pub description: String,
    /// `DTSTART`, or a to-do's `DUE`.
    pub start: IcsDate,
    /// An event's `DTEND`, when it has one that reads.
    pub end: Option<IcsDate>,
    /// `DURATION`, read only when there is no `DTEND` to read (an event) or
    /// at all (a to-do).
    pub duration_ms: Option<f64>,
    pub rrule: Option<String>,
    /// The series has exceptions (`EXDATE`/`RDATE`) NotaBene cannot hold.
    pub exceptions: bool,
    /// An override of one occurrence of another event's series.
    pub overrides_occurrence: bool,
    pub alarm: Option<IcsAlarm>,
    pub completed: bool,
    pub location: Option<String>,
    /// `CATEGORIES` — where a school's export names the course.
    pub categories: Vec<String>,
    /// `STATUS:CANCELLED` — a session that was called off.
    pub cancelled: bool,
    /// `EXDATE` values: the occurrences a series leaves out.
    pub exdates: Vec<IcsDate>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IcsSkipReason {
    NoDate,
    Unsupported,
}

/// A component that is not an event or a to-do, or one without a date.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcsSkipped {
    pub summary: String,
    pub reason: IcsSkipReason,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcsRead {
    pub events: Vec<IcsComponent>,
    pub skipped: Vec<IcsSkipped>,
}

/// §3.3.11 in reverse: `\\`, `\;`, `\,`, `\n` and `\N`. Any other backslash
/// is kept as written.
pub fn unescape_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\\' {
            match chars.peek() {
                Some('n' | 'N') => {
                    chars.next();
                    out.push('\n');
                    continue;
                }
                Some(&next @ ('\\' | ';' | ',')) => {
                    chars.next();
                    out.push(next);
                    continue;
                }
                _ => {}
            }
        }
        out.push(character);
    }
    out
}

/// A property's parameters, the last of a repeated name winning.
#[derive(Debug, Default)]
struct Params(Vec<(String, String)>);

impl Params {
    fn get(&self, name: &str) -> Option<&str> {
        self.0
            .iter()
            .rev()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

#[derive(Debug)]
struct ContentLine {
    name: String,
    params: Params,
    value: String,
}

/// `DTSTART;TZID="Europe/Paris";VALUE=DATE-TIME:20260131T090000`. The name
/// part is split on every `;`, quotes or not, as it always was.
fn parse_line(line: &str) -> Option<ContentLine> {
    let mut in_quotes = false;
    let mut colon = None;
    for (index, character) in line.char_indices() {
        if character == '"' {
            in_quotes = !in_quotes;
        } else if character == ':' && !in_quotes {
            colon = Some(index);
            break;
        }
    }
    let colon = colon.filter(|colon| *colon > 0)?;
    let mut parts = line[..colon].split(';');
    let name = parts.next().unwrap_or_default().to_uppercase();
    let mut params = Params::default();
    for param in parts {
        if let Some(equals) = param.find('=').filter(|equals| *equals > 0) {
            let value = &param[equals + 1..];
            let value = value.strip_prefix('"').unwrap_or(value);
            let value = value.strip_suffix('"').unwrap_or(value);
            params
                .0
                .push((param[..equals].to_uppercase(), value.to_owned()));
        }
    }
    Some(ContentLine {
        name,
        params,
        value: line[colon + 1..].to_owned(),
    })
}

fn digits(value: &str) -> Option<u32> {
    value
        .bytes()
        .all(|byte| byte.is_ascii_digit())
        .then(|| value.parse().ok())
        .flatten()
}

/// An iCalendar date or date-time as written.
///
/// `Z` is UTC; a `TZID` is the zone database's; a bare date-time is
/// floating; a date alone — or `VALUE=DATE` — is all-day. `None` when the
/// value is not one of those shapes.
pub fn parse_ics_date(
    value: &str,
    value_param: Option<&str>,
    tzid: Option<&str>,
) -> Option<IcsDate> {
    let value = js_trim(value);
    if !value.is_ascii() || !matches!(value.len(), 8 | 15 | 16) {
        return None;
    }
    let year = digits(&value[0..4])?;
    let month = digits(&value[4..6])?;
    let day = digits(&value[6..8])?;
    let time = if value.len() == 8 {
        None
    } else {
        if &value[8..9] != "T" {
            return None;
        }
        let utc = match &value[15..] {
            "" => false,
            "Z" => true,
            _ => return None,
        };
        Some((
            digits(&value[9..11])?,
            digits(&value[11..13])?,
            digits(&value[13..15])?,
            utc,
        ))
    };
    let date = |kind, (hour, minute, second), tzid: Option<&str>| IcsDate {
        kind,
        year,
        month,
        day,
        hour,
        minute,
        second,
        tzid: tzid.map(str::to_owned),
    };
    let Some((hour, minute, second, utc)) = time.filter(|_| value_param != Some("DATE")) else {
        return Some(date(IcsDateKind::Date, (0, 0, 0), None));
    };
    let clock = (hour, minute, second);
    Some(if utc {
        date(IcsDateKind::Utc, clock, None)
    } else if let Some(tzid) = tzid.filter(|tzid| !tzid.is_empty()) {
        date(IcsDateKind::Zoned, clock, Some(tzid))
    } else {
        date(IcsDateKind::Floating, clock, None)
    })
}

/// `P1W`, `-PT15M`, `P1DT2H30M`, in milliseconds. A duration too long to be
/// a number is `None`, like one that does not read.
pub fn parse_ics_duration(value: &str) -> Option<f64> {
    let value = js_trim(value);
    if value == "P" || value.ends_with('T') {
        return None;
    }
    let (negative, rest) = match value.as_bytes().first() {
        Some(b'-') => (true, &value[1..]),
        Some(b'+') => (false, &value[1..]),
        _ => (false, value),
    };
    let mut rest = rest.strip_prefix('P')?;
    // `(\d+)X` for each designator in order, each optional.
    let mut take = |designator: char| -> Option<f64> {
        let end = rest
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(rest.len());
        if end == 0 || !rest[end..].starts_with(designator) {
            return None;
        }
        let number = rest[..end].parse::<f64>().ok();
        rest = &rest[end + 1..];
        number
    };
    let weeks = take('W').unwrap_or(0.0);
    let days = take('D').unwrap_or(0.0);
    let (mut hours, mut minutes, mut seconds) = (0.0, 0.0, 0.0);
    if let Some(time) = rest.strip_prefix('T') {
        rest = time;
        let mut take = |designator: char| -> Option<f64> {
            let end = rest
                .find(|c: char| !c.is_ascii_digit())
                .unwrap_or(rest.len());
            if end == 0 || !rest[end..].starts_with(designator) {
                return None;
            }
            let number = rest[..end].parse::<f64>().ok();
            rest = &rest[end + 1..];
            number
        };
        hours = take('H').unwrap_or(0.0);
        minutes = take('M').unwrap_or(0.0);
        seconds = take('S').unwrap_or(0.0);
    }
    if !rest.is_empty() {
        return None;
    }
    let total =
        (weeks * 7.0 * 86_400.0 + days * 86_400.0 + hours * 3_600.0 + minutes * 60.0 + seconds)
            * 1000.0;
    if !total.is_finite() {
        return None;
    }
    Some(if negative { -total } else { total })
}

/// Unfold before anything else: a folded line is one property (§3.1).
fn unfold(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(character) = chars.next() {
        let newline = match character {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                true
            }
            '\n' => true,
            _ => false,
        };
        if !newline {
            out.push(character);
            continue;
        }
        if matches!(chars.peek(), Some(' ' | '\t')) {
            chars.next();
        } else {
            out.push('\n');
        }
    }
    out
}

fn trim_end(value: &str) -> &str {
    value.trim_end_matches(is_js_whitespace)
}

/// `/^BEGIN:(VEVENT|VTODO)\s*$/i`: ASCII case only, nothing before it.
fn opens_component(line: &str) -> bool {
    let line = trim_end(line);
    line.eq_ignore_ascii_case("BEGIN:VEVENT") || line.eq_ignore_ascii_case("BEGIN:VTODO")
}

/// Text through the same steps as every capped property: unescape, cut,
/// trim.
fn capped(value: &str, max: usize) -> String {
    js_trim(slice_utf16(&unescape_text(value), max)).to_owned()
}

/// Split on unescaped commas only: `\,` is a comma inside one name.
fn split_unescaped_commas(value: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut previous = None;
    for (index, character) in value.char_indices() {
        if character == ',' && previous != Some('\\') {
            parts.push(&value[start..index]);
            start = index + 1;
        }
        previous = Some(character);
    }
    parts.push(&value[start..]);
    parts
}

fn finish(
    kind: IcsKind,
    props: &[ContentLine],
    alarms: &[Vec<ContentLine>],
    events: &mut Vec<IcsComponent>,
    skipped: &mut Vec<IcsSkipped>,
) {
    let first = |name: &str| props.iter().find(|prop| prop.name == name);
    let text = |name: &str, max: usize| capped(first(name).map_or("", |p| p.value.as_str()), max);
    let date_of = |prop: &ContentLine| {
        parse_ics_date(
            &prop.value,
            prop.params.get("VALUE"),
            prop.params.get("TZID"),
        )
    };

    let summary = text("SUMMARY", 500);
    let date_prop = match kind {
        IcsKind::Todo => first("DUE").or_else(|| first("DTSTART")),
        IcsKind::Event => first("DTSTART"),
    };
    let Some(start) = date_prop.and_then(date_of) else {
        skipped.push(IcsSkipped {
            summary,
            reason: IcsSkipReason::NoDate,
        });
        return;
    };

    let mut end = None;
    let mut duration_ms = None;
    let end_prop = first(match kind {
        IcsKind::Todo => "DTSTART",
        IcsKind::Event => "DTEND",
    });
    match (kind, end_prop) {
        (IcsKind::Event, Some(prop)) => end = date_of(prop),
        _ => {
            if let Some(prop) = first("DURATION") {
                duration_ms = parse_ics_duration(&prop.value);
            }
        }
    }

    let mut alarm = None;
    for entries in alarms {
        let Some(trigger) = entries.iter().find(|prop| prop.name == "TRIGGER") else {
            continue;
        };
        alarm = if trigger.params.get("VALUE") == Some("DATE-TIME") {
            date_of(trigger).map(|at| IcsAlarm::At { at })
        } else {
            parse_ics_duration(&trigger.value).map(|offset_ms| IcsAlarm::Offset {
                offset_ms,
                related_end: trigger.params.get("RELATED") == Some("END"),
            })
        };
        if alarm.is_some() {
            break;
        }
    }

    let status = first("STATUS").map_or(String::new(), |prop| prop.value.to_uppercase());
    let location = text("LOCATION", 500);
    events.push(IcsComponent {
        kind,
        uid: text("UID", 500),
        summary,
        description: text("DESCRIPTION", MAX_TEXT),
        start,
        end,
        duration_ms,
        rrule: first("RRULE").map(|prop| js_trim(&prop.value).to_owned()),
        exceptions: props
            .iter()
            .any(|prop| prop.name == "EXDATE" || prop.name == "RDATE"),
        overrides_occurrence: first("RECURRENCE-ID").is_some(),
        alarm,
        completed: kind == IcsKind::Todo && (status == "COMPLETED" || first("COMPLETED").is_some()),
        location: (!location.is_empty()).then_some(location),
        categories: props
            .iter()
            .filter(|prop| prop.name == "CATEGORIES")
            .flat_map(|prop| split_unescaped_commas(&prop.value))
            .map(|name| slice_utf16(js_trim(&unescape_text(name)), 200).to_owned())
            .filter(|name| !name.is_empty())
            .collect(),
        cancelled: status == "CANCELLED",
        exdates: props
            .iter()
            .filter(|prop| prop.name == "EXDATE")
            .flat_map(|prop| {
                prop.value.split(',').filter_map(|value| {
                    parse_ics_date(value, prop.params.get("VALUE"), prop.params.get("TZID"))
                })
            })
            .collect(),
    });
}

/// Read a calendar's events and to-dos, refusing a file that is too large,
/// is not a calendar, or holds too many components — in that order, and
/// before parsing.
pub fn parse_ics(text: &str) -> Result<IcsRead, IcsRefusal> {
    if text.len() > MAX_ICS_BYTES {
        return Err(IcsRefusal::TooLarge);
    }
    let unfolded = unfold(text);
    let lines: Vec<&str> = unfolded.split('\n').collect();
    if !lines
        .iter()
        .any(|line| js_trim(line).to_uppercase() == "BEGIN:VCALENDAR")
    {
        return Err(IcsRefusal::NotCalendar);
    }
    if lines.iter().filter(|line| opens_component(line)).count() > MAX_ICS_EVENTS {
        return Err(IcsRefusal::TooManyEvents);
    }

    let mut events = Vec::new();
    let mut skipped = Vec::new();
    let mut stack: Vec<String> = Vec::new();
    let mut props: Vec<ContentLine> = Vec::new();
    let mut alarm: Option<Vec<ContentLine>> = None;
    let mut alarms: Vec<Vec<ContentLine>> = Vec::new();

    for raw in lines {
        let line = trim_end(raw);
        if line.is_empty() {
            continue;
        }
        let Some(parsed) = parse_line(line) else {
            continue;
        };
        if parsed.name == "BEGIN" {
            let component = js_trim(&parsed.value).to_uppercase();
            match component.as_str() {
                "VEVENT" | "VTODO" => {
                    props.clear();
                    alarms.clear();
                }
                "VALARM" => alarm = Some(Vec::new()),
                "VCALENDAR" | "VTIMEZONE" | "STANDARD" | "DAYLIGHT" => {}
                _ if stack.len() == 1 => skipped.push(IcsSkipped {
                    summary: component.clone(),
                    reason: IcsSkipReason::Unsupported,
                }),
                _ => {}
            }
            stack.push(component);
            continue;
        }
        if parsed.name == "END" {
            let component = stack.pop();
            match component.as_deref() {
                Some("VALARM") if alarm.is_some() => alarms.extend(alarm.take()),
                Some("VEVENT") => {
                    finish(IcsKind::Event, &props, &alarms, &mut events, &mut skipped)
                }
                Some("VTODO") => finish(IcsKind::Todo, &props, &alarms, &mut events, &mut skipped),
                _ => {}
            }
            if component.as_deref() != Some(js_trim(&parsed.value).to_uppercase().as_str()) {
                stack.clear();
            }
            continue;
        }
        match (stack.last().map(String::as_str), alarm.as_mut()) {
            (Some("VALARM"), Some(alarm)) => alarm.push(parsed),
            (Some("VEVENT" | "VTODO"), _) => props.push(parsed),
            _ => {}
        }
    }

    Ok(IcsRead { events, skipped })
}

// ---------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------

const WEEKDAY_CODES: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RruleFidelity {
    /// It repeats in NotaBene exactly as in the calendar.
    Exact,
    /// The shape fits, but the series ends, which a single rolling task
    /// cannot hold.
    Simplified,
    /// The shape does not fit any preset.
    Unsupported,
}

/// A NotaBene recurrence preset, before it is anchored to a due date.
/// Numbers are `Number()`'s, so a `BYMONTHDAY` of `1.5` stays one.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RruleRecurrence {
    pub freq: &'static str,
    pub interval: f64,
    pub weekdays: Vec<u8>,
    pub month_day: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MappedRrule {
    pub recurrence: Option<RruleRecurrence>,
    pub fidelity: RruleFidelity,
    pub until: Option<IcsDate>,
    /// `COUNT` when it is a finite number.
    pub count: Option<f64>,
}

/// An `RRULE` as one of the three presets (daily, weekly on some days,
/// monthly on a day — "the 31st, or the month's last day" included), or
/// unsupported.
pub fn map_rrule(rrule: &str) -> MappedRrule {
    let unsupported = MappedRrule {
        recurrence: None,
        fidelity: RruleFidelity::Unsupported,
        until: None,
        count: None,
    };
    // `const [key, value] = part.split('=')`: the second piece is the value,
    // whatever follows a second `=`.
    let mut fields: Vec<(String, String)> = Vec::new();
    for part in rrule.split(';') {
        let mut pieces = part.split('=');
        let key = pieces.next().unwrap_or_default();
        let Some(value) = pieces.next() else { continue };
        if key.is_empty() {
            continue;
        }
        let key = key.to_uppercase();
        let value = value.to_uppercase();
        match fields.iter_mut().find(|(name, _)| *name == key) {
            Some(entry) => entry.1 = value,
            None => fields.push((key, value)),
        }
    }
    let get = |name: &str| {
        fields
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    };
    // An empty value is absent, as JavaScript's truthiness had it.
    let present = |name: &str| get(name).filter(|value| !value.is_empty());

    let freq = match get("FREQ") {
        Some("DAILY") => "daily",
        Some("WEEKLY") => "weekly",
        Some("MONTHLY") => "monthly",
        _ => return unsupported,
    };
    let interval = string_to_number(get("INTERVAL").unwrap_or("1"));
    if interval.fract() != 0.0 || !(1.0..=52.0).contains(&interval) {
        return unsupported;
    }
    const KNOWN: [&str; 8] = [
        "FREQ",
        "INTERVAL",
        "BYDAY",
        "BYMONTHDAY",
        "BYSETPOS",
        "COUNT",
        "UNTIL",
        "WKST",
    ];
    if fields.iter().any(|(key, _)| !KNOWN.contains(&key.as_str())) {
        return unsupported;
    }
    let mut recurrence = RruleRecurrence {
        freq,
        interval,
        weekdays: Vec::new(),
        month_day: None,
    };

    if let Some(by_day) = present("BYDAY") {
        if freq != "weekly" {
            return unsupported;
        }
        let mut days = Vec::new();
        for code in by_day.split(',') {
            // `1MO` — "the first Monday" — has a numeric prefix and no preset.
            let Some(day) = WEEKDAY_CODES.iter().position(|known| *known == code) else {
                return unsupported;
            };
            days.push(day as u8);
        }
        days.sort_unstable();
        days.dedup();
        recurrence.weekdays = days;
    }

    let by_set_pos = present("BYSETPOS");
    if let Some(by_month_day) = present("BYMONTHDAY") {
        if freq != "monthly" {
            return unsupported;
        }
        let days: Vec<f64> = by_month_day.split(',').map(string_to_number).collect();
        let last = days[days.len() - 1];
        if days.len() == 1 && (1.0..=31.0).contains(&days[0]) && by_set_pos.is_none() {
            recurrence.month_day = Some(days[0]);
        } else if by_set_pos == Some("-1")
            && days.len() >= 2
            && days
                .iter()
                .enumerate()
                .all(|(index, day)| *day == 28.0 + index as f64)
            && last <= 31.0
        {
            // What NotaBene exports for "the 30th, or the last day of a
            // shorter month": 28,29,30 with BYSETPOS=-1.
            recurrence.month_day = Some(last);
        } else {
            return unsupported;
        }
    } else if by_set_pos.is_some() {
        return unsupported;
    }

    let until = present("UNTIL").and_then(|value| parse_ics_date(value, None, None));
    let count = get("COUNT").map(string_to_number);
    let ends = until.is_some() || count.is_some_and(|count| count != 0.0 && !count.is_nan());
    MappedRrule {
        recurrence: Some(recurrence),
        fidelity: if ends {
            RruleFidelity::Simplified
        } else {
            RruleFidelity::Exact
        },
        until,
        count: count.filter(|count| count.is_finite()),
    }
}

/// A weekly series a course meeting can hold exactly.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklySeries {
    pub weekdays: Vec<u8>,
    /// The last day, `YYYY-MM-DD`.
    pub until: String,
}

/// The last year a series may end in. A count that reaches past it ends no
/// term anyone holds, and finding its day would walk the count.
const MAX_SERIES_YEAR: i64 = 9_999;
/// More meetings than that many years hold, seven a week from the year 100.
const MAX_SERIES_COUNT: f64 = 4_000_000.0;

/// An `RRULE` as a timetable reads it: `FREQ=WEEKLY` with an optional
/// `BYDAY`, `UNTIL` or `COUNT`, and nothing else — the only repetition a
/// meeting can hold exactly — that ends. `start_day` is the first session's
/// local day (`YYYY-MM-DD`). `None` for anything else, an endless series
/// included: it has no term to hold.
pub fn weekly_series(rrule: &str, start_day: &str) -> Option<WeeklySeries> {
    let mut parts: Vec<(String, String)> = Vec::new();
    for part in rrule.split(';') {
        let mut pieces = part.split('=');
        let name = pieces.next().unwrap_or_default().to_uppercase();
        let value = pieces.next().unwrap_or_default().to_uppercase();
        match parts.iter_mut().find(|(key, _)| *key == name) {
            Some(entry) => entry.1 = value,
            None => parts.push((name, value)),
        }
    }
    let get = |name: &str| {
        parts
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    };
    if get("FREQ") != Some("WEEKLY") || get("INTERVAL").unwrap_or("1") != "1" {
        return None;
    }
    const ALLOWED: [&str; 6] = ["FREQ", "INTERVAL", "BYDAY", "UNTIL", "COUNT", "WKST"];
    if parts
        .iter()
        .any(|(name, _)| !ALLOWED.contains(&name.as_str()))
    {
        return None;
    }
    let start = parse_local_day(start_day)?;
    let mut weekdays = match get("BYDAY").filter(|value| !value.is_empty()) {
        Some(by_day) => by_day
            .split(',')
            .map(|code| {
                WEEKDAY_CODES
                    .iter()
                    .position(|known| *known == code)
                    .map(|day| day as u8)
            })
            .collect::<Option<Vec<_>>>()?,
        None => vec![weekday(start) as u8],
    };
    weekdays.sort_unstable();
    weekdays.dedup();

    let until = match get("UNTIL").filter(|value| !value.is_empty()) {
        Some(raw) => {
            let digits = raw.as_bytes().get(..8)?;
            if !digits.iter().all(u8::is_ascii_digit) {
                return None;
            }
            Some(format!("{}-{}-{}", &raw[0..4], &raw[4..6], &raw[6..8]))
        }
        None => None,
    };
    let count = get("COUNT").map(string_to_number);
    if count.is_some_and(|count| !(count > 0.0)) {
        return None;
    }
    let until = match (until, count) {
        (Some(until), _) => until,
        (None, Some(count)) => until_for_count(start, &weekdays, count)?,
        (None, None) => return None,
    };
    Some(WeeklySeries { weekdays, until })
}

/// The last day of a weekly series that stops after `count` meetings: the
/// `count`-th day from `start` on one of `weekdays`. A count that is not a
/// whole number is never reached, and the walk it bounded — `7 × count + 7`
/// days — ends where it stops.
fn until_for_count(start: i64, weekdays: &[u8], count: f64) -> Option<String> {
    if !(count <= MAX_SERIES_COUNT) {
        return None;
    }
    let day = if count.fract() == 0.0 {
        let offsets: Vec<i64> = (0..7)
            .filter(|offset| weekdays.contains(&(weekday(start + offset) as u8)))
            .collect();
        let per_week = offsets.len() as i64;
        if per_week == 0 {
            return None;
        }
        let met = count as i64 - 1;
        start + (met / per_week) * 7 + *offsets.get((met % per_week) as usize)?
    } else {
        start + (count * 7.0 + 7.0).ceil() as i64
    };
    let (year, _, _) = super::civil_from_days(day);
    (year <= MAX_SERIES_YEAR).then(|| format_day(day))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn calendar(lines: &[&str]) -> String {
        let mut all = vec!["BEGIN:VCALENDAR", "VERSION:2.0"];
        all.extend_from_slice(lines);
        all.push("END:VCALENDAR");
        all.join("\r\n")
    }

    #[test]
    fn unfolds_unescapes_and_reads_an_event_with_its_alarm() {
        let text = calendar(&[
            "BEGIN:VEVENT",
            "UID:1234@moodle.example.edu",
            "SUMMARY:Essay 2\r\n  is due",
            "DESCRIPTION:Submit via the course page\\, as a PDF.",
            "DTSTART:20990310T225900Z",
            "DTEND:20990310T225900Z",
            "BEGIN:VALARM",
            "TRIGGER:-PT1H",
            "END:VALARM",
            "END:VEVENT",
        ]);
        let read = parse_ics(&text).unwrap();
        let event = &read.events[0];
        assert_eq!(event.summary, "Essay 2 is due");
        assert_eq!(event.description, "Submit via the course page, as a PDF.");
        assert_eq!(event.start.kind, IcsDateKind::Utc);
        assert_eq!((event.start.year, event.start.hour), (2099, 22));
        assert_eq!(event.end.as_ref().unwrap().minute, 59);
        assert_eq!(
            event.alarm,
            Some(IcsAlarm::Offset {
                offset_ms: -3_600_000.0,
                related_end: false
            })
        );
    }

    #[test]
    fn refuses_in_order_before_parsing() {
        assert_eq!(parse_ics("hello"), Err(IcsRefusal::NotCalendar));
        let big = "x".repeat(MAX_ICS_BYTES + 1);
        assert_eq!(parse_ics(&big), Err(IcsRefusal::TooLarge));
        let many: Vec<&str> = std::iter::repeat("begin:vtodo \t").take(5_001).collect();
        assert_eq!(parse_ics(&calendar(&many)), Err(IcsRefusal::TooManyEvents));
        // A parameter hides the line from the count, as the regex did.
        let hidden: Vec<&str> = std::iter::repeat("BEGIN;X=1:VEVENT").take(5_001).collect();
        assert!(parse_ics(&calendar(&hidden)).is_ok());
    }

    #[test]
    fn reads_todos_and_skips_what_it_cannot_hold() {
        let text = calendar(&[
            "BEGIN:VTODO",
            "UID:t",
            "SUMMARY:Read ch. 3",
            "DUE;VALUE=DATE:20990401",
            "STATUS:COMPLETED",
            "END:VTODO",
            "BEGIN:VEVENT",
            "SUMMARY:Floating",
            "END:VEVENT",
            "BEGIN:VJOURNAL",
            "END:VJOURNAL",
        ]);
        let read = parse_ics(&text).unwrap();
        assert_eq!(read.events.len(), 1);
        assert!(read.events[0].completed);
        assert_eq!(read.events[0].start.kind, IcsDateKind::Date);
        assert_eq!(
            read.skipped,
            vec![
                IcsSkipped {
                    summary: "Floating".into(),
                    reason: IcsSkipReason::NoDate
                },
                IcsSkipped {
                    summary: "VJOURNAL".into(),
                    reason: IcsSkipReason::Unsupported
                },
            ]
        );
    }

    #[test]
    fn reads_categories_exdates_and_status() {
        let text = calendar(&[
            "BEGIN:VEVENT",
            "UID:w",
            "DTSTART;TZID=\"Europe/Paris\":20260907T100000",
            "CATEGORIES:Droit\\, public,Langues, ,X",
            "EXDATE;TZID=Europe/Paris:20261111T100000,bad,20261118T100000",
            "STATUS:cancelled",
            "END:VEVENT",
        ]);
        let event = &parse_ics(&text).unwrap().events[0];
        assert_eq!(event.categories, ["Droit, public", "Langues", "X"]);
        assert_eq!(event.start.tzid.as_deref(), Some("Europe/Paris"));
        assert_eq!(event.exdates.len(), 2);
        assert!(event.exceptions && event.cancelled);
    }

    #[test]
    fn parses_dates_and_durations() {
        let date = parse_ics_date("20260331", Some("DATE"), None).unwrap();
        assert_eq!(date.kind, IcsDateKind::Date);
        let zoned = parse_ics_date(" 20260105T100000 ", None, Some("Europe/Paris")).unwrap();
        assert_eq!(zoned.kind, IcsDateKind::Zoned);
        assert_eq!(
            parse_ics_date("20260105T100000", None, Some(""))
                .unwrap()
                .kind,
            IcsDateKind::Floating
        );
        assert_eq!(parse_ics_date("20260105T1000", None, None), None);
        assert_eq!(parse_ics_date("２０２６0101", None, None), None);
        assert_eq!(parse_ics_duration("-PT15M"), Some(-900_000.0));
        assert_eq!(parse_ics_duration("P1W"), Some(604_800_000.0));
        assert_eq!(parse_ics_duration("P1DT2H"), Some(93_600_000.0));
        assert_eq!(parse_ics_duration("+P"), Some(0.0));
        assert_eq!(parse_ics_duration("P"), None);
        assert_eq!(parse_ics_duration("PT1H2H"), None);
        assert_eq!(parse_ics_duration(&format!("P{}D", "9".repeat(400))), None);
        assert_eq!(
            unescape_text("a\\, b\\; c\\\\ d\\ne\\x"),
            "a, b; c\\ d\ne\\x"
        );
    }

    #[test]
    fn maps_rules_onto_the_presets() {
        let weekly = map_rrule("FREQ=WEEKLY;INTERVAL=2;BYDAY=TH,TU,TU");
        assert_eq!(weekly.fidelity, RruleFidelity::Exact);
        assert_eq!(weekly.recurrence.unwrap().weekdays, [2, 4]);
        let last = map_rrule("FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
        assert_eq!(last.recurrence.unwrap().month_day, Some(31.0));
        assert_eq!(
            map_rrule("FREQ=DAILY;COUNT=5").fidelity,
            RruleFidelity::Simplified
        );
        assert_eq!(
            map_rrule("FREQ=DAILY;COUNT=").fidelity,
            RruleFidelity::Exact
        );
        let infinite = map_rrule("FREQ=DAILY;COUNT=Infinity");
        assert_eq!(
            (infinite.fidelity, infinite.count),
            (RruleFidelity::Exact, None)
        );
        assert_eq!(
            map_rrule("FREQ=DAILY;COUNT=inf").fidelity,
            RruleFidelity::Exact
        );
        assert_eq!(
            map_rrule("FREQ=MONTHLY;BYDAY=1MO").fidelity,
            RruleFidelity::Unsupported
        );
        assert_eq!(
            map_rrule("FREQ=YEARLY").fidelity,
            RruleFidelity::Unsupported
        );
        assert_eq!(
            map_rrule("FREQ=WEEKLY;BYHOUR=9").fidelity,
            RruleFidelity::Unsupported
        );
        assert_eq!(
            map_rrule("FREQ=DAILY;INTERVAL=0x10")
                .recurrence
                .unwrap()
                .interval,
            16.0
        );
    }

    #[test]
    fn reads_weekly_series_for_a_timetable() {
        assert_eq!(
            weekly_series(
                "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261218T225959Z",
                "2026-09-07"
            ),
            Some(WeeklySeries {
                weekdays: vec![1, 3],
                until: "2026-12-18".into()
            })
        );
        // 10 September 2026 is a Thursday: Tu Th, five times, ends the 24th.
        assert_eq!(
            weekly_series("FREQ=WEEKLY;BYDAY=TU,TH;COUNT=5", "2026-09-10")
                .unwrap()
                .until,
            "2026-09-24"
        );
        assert_eq!(
            weekly_series("FREQ=WEEKLY;COUNT=1.5", "2026-09-10")
                .unwrap()
                .until,
            "2026-09-28"
        );
        assert_eq!(weekly_series("FREQ=WEEKLY", "2026-09-10"), None);
        assert_eq!(
            weekly_series("FREQ=WEEKLY;UNTIL=20261201;", "2026-09-10"),
            None
        );
        assert_eq!(
            weekly_series("FREQ=WEEKLY;COUNT=0;UNTIL=20261001", "2026-09-10"),
            None
        );
        assert_eq!(weekly_series("FREQ=WEEKLY;COUNT=1e400", "2026-09-10"), None);
        assert_eq!(weekly_series("FREQ=WEEKLY;COUNT=1e12", "2026-09-10"), None);
        // Uppercased before `Number()`, which reads neither as a number.
        assert_eq!(
            weekly_series("FREQ=WEEKLY;UNTIL=20261201;COUNT=inf", "2026-09-10"),
            None
        );
        assert_eq!(
            weekly_series("FREQ=WEEKLY;UNTIL=20261201;COUNT=infinity", "2026-09-10"),
            None
        );
    }
}
