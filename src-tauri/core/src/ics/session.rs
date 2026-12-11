//! A calendar event read as a timetable session (plan §4 item 1).
//!
//! What a school's export actually looks like decided the shape (a real INSP
//! week from inscal, 2026-11-27): no `RRULE` at all, one event per session,
//! times in a `TZID`, the course in `CATEGORIES`, the session's own title in
//! `SUMMARY`. So **a session is a dated meeting** — `from === until`, one
//! weekday — and weekly repetition is the exception, read only from a plain
//! weekly `RRULE` that ends.
//!
//! Times are floating local minutes and days floating `YYYY-MM-DD`: the
//! caller reads them off the instants the reader resolved, in the student's
//! zone, which is the wall-clock time they will live the lecture at.

use serde::{Deserialize, Serialize};

use super::read::weekly_series;
use super::{parse_local_day, slice_utf16, weekday};
use crate::unicode::js_trim;

/// The last minute of a day: midnight is the next day's 00:00, which neither
/// a time field nor an iCalendar time can say as "24:00".
const LAST_MINUTE: f64 = 24.0 * 60.0 - 1.0;

/// One event's wall-clock values, as the caller read them in its own zone.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionClock {
    /// The start's local day.
    pub day: String,
    /// The local day of the last millisecond before the end.
    pub end_day: String,
    /// Minutes past local midnight at the start.
    pub start: f64,
    /// Minutes past local midnight at the end; `None` when the end is no
    /// date.
    pub end: Option<f64>,
    /// The local days of the event's `EXDATE`s.
    #[serde(default)]
    pub skip: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionEvent {
    pub uid: String,
    pub summary: String,
    pub location: Option<String>,
    pub rrule: Option<String>,
    pub all_day: bool,
    pub duration_minutes: Option<f64>,
    pub overrides_occurrence: bool,
    /// What the task import would take as a deadline: a task, not a class.
    pub deadline: bool,
    /// Present when the event has a positive duration.
    pub clock: Option<SessionClock>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionSkip {
    Override,
    AllDay,
    NoEnd,
    Deadline,
    MultiDay,
    UnsupportedRepeat,
}

/// A meeting as it would be written, without the id the planner gives it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMeeting {
    pub title: Option<String>,
    pub start: f64,
    pub end: f64,
    pub location: Option<String>,
    pub from: String,
    pub until: String,
    pub weekdays: Vec<u8>,
    pub skip: Vec<String>,
    pub template_id: Option<String>,
    pub import_key: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", untagged)]
pub enum SessionRead {
    Meeting { meeting: SessionMeeting },
    Skip { skip: SessionSkip },
}

fn skip(reason: SessionSkip) -> SessionRead {
    SessionRead::Skip { skip: reason }
}

/// One event as a meeting, or why it is not one.
pub fn read_session(event: &SessionEvent) -> SessionRead {
    if event.overrides_occurrence {
        return skip(SessionSkip::Override);
    }
    if event.all_day {
        return skip(SessionSkip::AllDay);
    }
    let clock = match (&event.clock, event.duration_minutes) {
        (Some(clock), Some(minutes)) if minutes > 0.0 => clock,
        _ => return skip(SessionSkip::NoEnd),
    };
    // A deadline is a task, not a class; the task import keeps it.
    if event.deadline {
        return skip(SessionSkip::Deadline);
    }
    // A session that runs past midnight is not a lecture a note is ready for.
    if clock.end_day != clock.day {
        return skip(SessionSkip::MultiDay);
    }
    let end = clock
        .end
        .filter(|end| *end != 0.0 && !end.is_nan())
        .unwrap_or(LAST_MINUTE);
    let title = slice_utf16(js_trim(&event.summary), 300);
    let import_key = format!("ics:{}", event.uid);
    let mut meeting = SessionMeeting {
        title: (!title.is_empty()).then(|| title.to_owned()),
        start: clock.start,
        end,
        location: event.location.clone(),
        from: clock.day.clone(),
        until: clock.day.clone(),
        weekdays: Vec::new(),
        skip: Vec::new(),
        template_id: None,
        import_key: slice_utf16(&import_key, 2_000).to_owned(),
    };
    match event.rrule.as_deref().filter(|rrule| !rrule.is_empty()) {
        None => {
            let Some(day) = parse_local_day(&clock.day) else {
                return skip(SessionSkip::UnsupportedRepeat);
            };
            meeting.weekdays = vec![weekday(day) as u8];
        }
        Some(rrule) => {
            // An endless series has no term to hold; the student can set one
            // by hand.
            let Some(series) = weekly_series(rrule, &clock.day) else {
                return skip(SessionSkip::UnsupportedRepeat);
            };
            meeting.weekdays = series.weekdays;
            meeting.until = series.until;
            let mut days = clock.skip.clone();
            days.sort();
            days.dedup();
            meeting.skip = days;
        }
    }
    SessionRead::Meeting { meeting }
}

/// Every event of a file, in order.
pub fn read_sessions(events: &[SessionEvent]) -> Vec<SessionRead> {
    events.iter().map(read_session).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(rrule: Option<&str>) -> SessionEvent {
        SessionEvent {
            uid: "w".into(),
            summary: "  Droit  ".into(),
            location: Some("Amphi".into()),
            rrule: rrule.map(str::to_owned),
            all_day: false,
            duration_minutes: Some(90.0),
            overrides_occurrence: false,
            deadline: false,
            clock: Some(SessionClock {
                day: "2026-09-07".into(),
                end_day: "2026-09-07".into(),
                start: 600.0,
                end: Some(690.0),
                skip: vec![
                    "2026-11-11".into(),
                    "2026-09-09".into(),
                    "2026-11-11".into(),
                ],
            }),
        }
    }

    fn meeting(read: SessionRead) -> SessionMeeting {
        match read {
            SessionRead::Meeting { meeting } => meeting,
            SessionRead::Skip { skip } => panic!("skipped: {skip:?}"),
        }
    }

    #[test]
    fn reads_a_session_as_one_dated_meeting() {
        let read = meeting(read_session(&event(None)));
        assert_eq!(read.title.as_deref(), Some("Droit"));
        assert_eq!(
            (read.from.as_str(), read.until.as_str()),
            ("2026-09-07", "2026-09-07")
        );
        assert_eq!(read.weekdays, [1]);
        assert_eq!((read.start, read.end), (600.0, 690.0));
        assert!(read.skip.is_empty());
        assert_eq!(read.import_key, "ics:w");
    }

    #[test]
    fn reads_a_weekly_series_with_its_skipped_days() {
        let read = meeting(read_session(&event(Some(
            "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261218T225959Z",
        ))));
        assert_eq!(read.weekdays, [1, 3]);
        assert_eq!(read.until, "2026-12-18");
        assert_eq!(read.skip, ["2026-09-09", "2026-11-11"]);
    }

    #[test]
    fn ends_at_midnight_on_the_last_minute() {
        let mut late = event(None);
        late.clock.as_mut().unwrap().end = Some(0.0);
        assert_eq!(meeting(read_session(&late)).end, LAST_MINUTE);
    }

    #[test]
    fn skips_in_order() {
        let mut all = event(Some("FREQ=MONTHLY"));
        all.overrides_occurrence = true;
        all.all_day = true;
        all.deadline = true;
        let reasons = [
            SessionSkip::Override,
            SessionSkip::AllDay,
            SessionSkip::NoEnd,
            SessionSkip::Deadline,
            SessionSkip::MultiDay,
            SessionSkip::UnsupportedRepeat,
        ];
        for (index, reason) in reasons.into_iter().enumerate() {
            assert_eq!(read_session(&all), skip(reason));
            match index {
                0 => all.overrides_occurrence = false,
                1 => {
                    all.all_day = false;
                    all.duration_minutes = Some(0.0);
                }
                2 => all.duration_minutes = Some(90.0),
                3 => {
                    all.deadline = false;
                    all.clock.as_mut().unwrap().end_day = "2026-09-08".into();
                }
                4 => all.clock.as_mut().unwrap().end_day = "2026-09-07".into(),
                _ => {}
            }
        }
    }
}
