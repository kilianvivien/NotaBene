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
    UpdateSection {
        section: Section,
    },
    UpdateTag {
        tag: Tag,
    },
    Timetable {
        groups: Vec<MeetingGroup>,
        palette: Vec<String>,
    },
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct MeetingGroup {
    target: Option<String>,
    create: Option<Course>,
    sessions: Vec<MeetingChange>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct MeetingChange {
    course_id: Option<String>,
    meeting_id: Option<String>,
    status: String,
    meeting: CourseMeeting,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct TimetableSummary {
    added: usize,
    updated: usize,
    removed: usize,
    courses_created: usize,
}

#[derive(Default, Serialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct OrganizationPlan {
    pub timetable: TimetableSummary,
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
) -> Result<OrganizationPlan, String> {
    let mut result = OrganizationPlan::default();
    match command {
        OrganizationCommand::UpdateSection { section } => result.sections.push(section),
        OrganizationCommand::UpdateTag { tag } => result.tags.push(tag),
        OrganizationCommand::Timetable { groups, palette } => {
            let mut rows: HashMap<_, _> = courses.into_iter().map(|c| (c.id.clone(), c)).collect();
            let mut touched = std::collections::BTreeSet::new();
            for group in groups {
                let mut target = group.target;
                if let Some(mut course) = group
                    .create
                    .filter(|_| group.sessions.iter().any(|s| s.meeting_id.is_none()))
                {
                    if rows.contains_key(&course.id) || course.name.trim().is_empty() {
                        return Err("invalid timetable course".into());
                    }
                    course.order = rows.len() as i64;
                    if !palette.is_empty() {
                        course.color = palette[rows.len() % palette.len()].clone();
                    }
                    target = Some(course.id.clone());
                    rows.insert(course.id.clone(), course);
                    result.timetable.courses_created += 1;
                }
                for change in group.sessions {
                    if change.status == "unchanged" {
                        continue;
                    }
                    // Existing sessions stay in their course even when new ones
                    // in the same category were skipped or mapped elsewhere.
                    let Some(id) = change.course_id.as_ref().or(target.as_ref()) else {
                        continue;
                    };
                    let list = &mut rows.get_mut(id).ok_or("missing timetable course")?.meetings;
                    if let Some(old) = change.meeting_id {
                        let at = list
                            .iter()
                            .position(|m| m.id == old)
                            .ok_or("missing timetable session")?;
                        match change.status.as_str() {
                            "cancelled" => {
                                list.remove(at);
                                result.timetable.removed += 1;
                            }
                            "changed" if change.meeting.id == old => {
                                list[at] = edit_meeting(change.meeting, None);
                                result.timetable.updated += 1;
                            }
                            _ => return Err("invalid timetable update".into()),
                        }
                    } else {
                        if change.status != "new"
                            || list.iter().any(|m| {
                                m.id == change.meeting.id
                                    || (m.import_key.is_some()
                                        && m.import_key == change.meeting.import_key)
                            })
                        {
                            return Err("duplicate or invalid timetable session".into());
                        }
                        list.push(edit_meeting(change.meeting, None));
                        result.timetable.added += 1;
                    }
                    touched.insert(id.clone());
                }
            }
            for id in touched {
                let mut course = rows.remove(&id).ok_or("missing timetable course")?;
                if course.meetings.len() > 400 {
                    return Err("too many course meetings".into());
                }
                course.updated_at = now.into();
                result.courses.push(course);
            }
        }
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
    Ok(result)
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
