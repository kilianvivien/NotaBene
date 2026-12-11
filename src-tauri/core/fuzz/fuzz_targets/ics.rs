//! Any text through the calendar reader: no panic, every cap held, every
//! rule it found through both rule readers, and what it read written back out
//! as tasks and read again to the same events.
#![no_main]

use libfuzzer_sys::fuzz_target;
use notabene_core::ics::{
    map_rrule, parse_ics, tasks_to_ics, weekly_series, CalendarOptions, CalendarTask, LocalDateTime,
};

fn utf16(value: &str) -> usize {
    value.encode_utf16().count()
}

fuzz_target!(|data: &[u8]| {
    if data.len() > 64 * 1024 {
        return;
    }
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    let Ok(read) = parse_ics(text) else { return };
    let mut tasks = Vec::new();
    for (index, event) in read.events.iter().enumerate() {
        assert!(utf16(&event.uid) <= 500);
        assert!(utf16(&event.summary) <= 500);
        assert!(utf16(&event.description) <= 10_000);
        assert!(event.location.as_ref().map_or(0, |l| utf16(l)) <= 500);
        assert!(event
            .categories
            .iter()
            .all(|c| !c.is_empty() && utf16(c) <= 200));
        assert!(event.duration_ms.map_or(true, f64::is_finite));
        if let Some(rrule) = &event.rrule {
            let _ = map_rrule(rrule);
            let _ = weekly_series(rrule, "2026-09-07");
        }
        serde_json::to_string(event).expect("an event serialises");
        let start = &event.start;
        tasks.push(CalendarTask {
            id: index.to_string(),
            title: event.summary.clone(),
            parent_title: None,
            has_parent: false,
            details: event.description.clone(),
            category: event.categories.first().cloned(),
            // What a `Date` would have made of the digits: a real day.
            due: Some(LocalDateTime {
                year: 1_000 + i64::from(start.year % 9_000),
                month: 1 + i64::from(start.month % 12),
                day: 1 + i64::from(start.day % 28),
                hour: i64::from(start.hour % 24),
                minute: i64::from(start.minute % 60),
                second: i64::from(start.second % 60),
            }),
            updated: Some(0.0),
            recurrence: None,
            remind_before_ms: event.duration_ms,
        });
    }
    let written = tasks_to_ics(&tasks, &CalendarOptions::default());
    let again = parse_ics(&written.ics).expect("the writer's output reads");
    assert_eq!(again.events.len(), tasks.len());
    for (event, task) in again.events.iter().zip(&tasks) {
        assert_eq!(event.summary, task.title);
    }
});
