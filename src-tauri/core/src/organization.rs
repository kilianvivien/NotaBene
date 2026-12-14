//! Commands that depend on the current ordering and tag namespace run where
//! that state is held. The caller mints the candidate ids and supplies colours.
use crate::library::{Course, CourseMeeting, Section, Tag};
use chrono::{Datelike, Days, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum OrganizationCommand {
    CreateCourse {
        course: Course,
        palette: Vec<String>,
    },
    UpdateCourse {
        course: Course,
    },
    ReorderCourses {
        ids: Vec<String>,
    },
    CreateSection {
        section: Section,
    },
    ReorderSections {
        course_id: String,
        ids: Vec<String>,
    },
    EnsureTags {
        tags: Vec<Tag>,
    },
}

#[derive(Default, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct OrganizationPlan {
    pub courses: Vec<Course>,
    pub sections: Vec<Section>,
    pub tags: Vec<Tag>,
    /// One resolved tag per candidate, including existing matches.
    pub resolved: Vec<Tag>,
}

fn tag_identity(tag: &Tag) -> (Option<String>, String) {
    (
        tag.namespace.clone(),
        tag.name.to_lowercase().nfc().collect(),
    )
}

pub fn plan(
    command: OrganizationCommand,
    courses: Vec<Course>,
    sections: Vec<Section>,
    tags: Vec<Tag>,
    now: &str,
) -> OrganizationPlan {
    let mut result = OrganizationPlan::default();
    match command {
        OrganizationCommand::CreateCourse {
            mut course,
            palette,
        } => {
            course.order = courses.len() as i64;
            if !palette.is_empty() {
                course.color = palette[courses.len() % palette.len()].clone()
            }
            result.courses.push(course);
        }
        OrganizationCommand::UpdateCourse { mut course } => {
            course.updated_at = now.into();
            result.courses.push(course);
        }
        OrganizationCommand::ReorderCourses { ids } => {
            let mut rows: HashMap<_, _> = courses.into_iter().map(|c| (c.id.clone(), c)).collect();
            for (index, id) in ids.iter().enumerate() {
                if let Some(mut course) = rows.remove(id) {
                    course.order = index as i64;
                    course.updated_at = now.into();
                    result.courses.push(course);
                }
            }
        }
        OrganizationCommand::CreateSection { mut section } => {
            section.order = sections
                .iter()
                .filter(|s| s.course_id == section.course_id)
                .count() as i64;
            result.sections.push(section);
        }
        OrganizationCommand::ReorderSections { course_id, ids } => {
            let mut rows: HashMap<_, _> = sections
                .into_iter()
                .filter(|s| s.course_id == course_id)
                .map(|s| (s.id.clone(), s))
                .collect();
            for (index, id) in ids.iter().enumerate() {
                if let Some(mut section) = rows.remove(id) {
                    section.order = index as i64;
                    result.sections.push(section);
                }
            }
        }
        OrganizationCommand::EnsureTags { tags: requested } => {
            let mut known = HashMap::new();
            for tag in tags {
                known.entry(tag_identity(&tag)).or_insert(tag);
            }
            for tag in requested {
                let found = known.entry(tag_identity(&tag)).or_insert_with(|| {
                    result.tags.push(tag.clone());
                    tag
                });
                result.resolved.push(found.clone());
            }
        }
    }
    result
}

fn day(date: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()
}

pub fn meets_on(meeting: &CourseMeeting, date: &str) -> bool {
    date >= meeting.from.as_str()
        && date <= meeting.until.as_str()
        && !meeting.skip.iter().any(|d| d == date)
        && day(date).is_some_and(|d| {
            meeting
                .weekdays
                .contains(&i64::from(d.weekday().num_days_from_sunday()))
        })
}

pub fn edit_meeting(mut meeting: CourseMeeting, weekly: Option<bool>) -> CourseMeeting {
    if let Some(enabled) = weekly {
        if enabled {
            if meeting.until <= meeting.from {
                if let Some(end) =
                    day(&meeting.from).and_then(|d| d.checked_add_days(Days::new(15 * 7 - 1)))
                {
                    meeting.until = end.to_string();
                }
            }
            return meeting;
        }
        meeting.until = meeting.from.clone();
    }
    for field in [&mut meeting.title, &mut meeting.location] {
        *field = field
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
    }
    if meeting.from == meeting.until {
        if let Some(date) = day(&meeting.from) {
            meeting.weekdays = vec![date.weekday().num_days_from_sunday().into()];
        }
        meeting.skip.clear();
    } else {
        meeting.weekdays.sort_unstable();
        meeting.weekdays.dedup();
        meeting.skip.sort();
        meeting.skip.dedup();
    }
    meeting
}

/// Return indices so callers retain the original course and meeting objects.
pub fn meetings_on(courses: &[Course], day: &str) -> Vec<(usize, usize)> {
    let mut matches = Vec::new();
    for (i, course) in courses.iter().enumerate() {
        if course.archived {
            continue;
        }
        for (j, meeting) in course.meetings.iter().enumerate() {
            if meets_on(meeting, day) {
                matches.push((i, j));
            }
        }
    }
    matches.sort_by_key(|&(i, j)| courses[i].meetings[j].start);
    matches
}

/// The host resolves floating local times to instants, including DST gaps.
pub fn current_meeting(times: &[(f64, f64)], now: f64, lead: f64) -> Option<usize> {
    times
        .iter()
        .enumerate()
        .filter(|(_, (start, end))| start - lead <= now && now < *end)
        .min_by(|(_, a), (_, b)| a.0.total_cmp(&b.0))
        .map(|(index, _)| index)
}
