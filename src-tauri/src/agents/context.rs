//! What the agent is told with each message, beside the student's words.
use notabene_core::agent::prompts;
use notabene_core::note::undo::run::Kept;
use serde::Deserialize;
use serde_json::json;

use super::scope::Scope;
use crate::db::{notes, organization, Store};

/// A passage is there to point at. The agent can read the note for the rest.
const LONGEST_SELECTION: usize = 2_000;
const LONGEST_STANDING: usize = 4_000;

/// What the window shows as the student writes.
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpAbout"))]
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    pub note_id: Option<String>,
    pub selection: Option<String>,
    /// What the agent may reach for this message and until the next one says
    /// otherwise.
    pub scope: Option<Scope>,
    /// Shown instead of the words sent: the name of a built-in skill.
    pub shown: Option<String>,
}

/// The skills are written for the in-app agent, which has more tools and a
/// field for what was not needed.
pub const SKILL: &str = "(The student picked this from NotaBene's list. Where it names a tool you do not have, do that step yourself and write the result with the tools you do have. Where it speaks of notNeeded or of the summary, say it in your answer.)";

pub(super) fn short(text: &str, most: usize) -> String {
    let mut short: String = text.chars().take(most).collect();
    if short.len() < text.len() {
        short.push('…');
    }
    short
}

/// Said once, before the first message.
pub fn guide(language: &str, today: &str, standing: &str) -> String {
    let language = if language == "fr" {
        "French"
    } else {
        "English"
    };
    let standing = match standing.trim() {
        "" => String::new(),
        text => format!(
            "(What this student always wants:\n{})",
            short(text, LONGEST_STANDING)
        ),
    };
    let clock = format!("Today is {today}.");
    let fields = json!({"language":language,"clock":clock,"standing":standing});
    let guide = prompts::prompt("chat", &fields).expect("a prompt that exists");
    guide.trim_end().into()
}

/// Said with the next message after the student undid a turn.
pub fn undone(kept: &[Kept]) -> String {
    let left: Vec<&str> = kept.iter().map(|kept| kept.name.as_str()).collect();
    let left = if left.is_empty() {
        String::new()
    } else {
        format!(" Left as they are: {}.", json!(left))
    };
    format!("The student undid what you changed in an earlier turn.{left} Read a note again before you change it, and do not make those changes again unless they ask.")
}

/// Said when a conversation goes on that had been left.
pub fn back(today: &str) -> String {
    format!("The student came back to this conversation. Today is {today}. Notes may have changed meanwhile: read one again before you change it. They are asked about each change again.")
}

/// For an engine that no longer has the conversation.
pub fn recall(said: &str) -> String {
    format!(
        "You no longer have the earlier part of this conversation. It ended like this: {}",
        json!(said)
    )
}

/// What the chat may reach, in words and with the id to use.
pub fn describe(store: &Store, scope: &Scope) -> String {
    match scope {
        Scope::Library => "the whole library".into(),
        Scope::Course { course_id } => {
            let courses = organization::list_courses(store).unwrap_or_default();
            let name = courses
                .iter()
                .find(|course| course.id == *course_id)
                .map_or("", |course| &course.name);
            format!("the course {} (courseId {course_id})", json!(name))
        }
        Scope::Selection { note_ids } => {
            let titles: Vec<String> = note_ids
                .iter()
                .take(20)
                .filter_map(|id| notes::get(store, id).ok().flatten())
                .map(|note| format!("{} (noteId {})", json!(note.title), note.id))
                .collect();
            let more = note_ids.len().saturating_sub(20);
            let more = if more > 0 {
                format!(" and {more} more")
            } else {
                String::new()
            };
            format!("only these notes: {}{more}", titles.join(", "))
        }
    }
}

/// The open note is `None` when this chat may not know of it.
pub fn now(scope: &str, open: Option<(&str, &str, &str)>, selection: Option<&str>) -> String {
    let mut told = format!("From NotaBene, as the student writes. You may reach {scope}.");
    if let Some((id, title, at)) = open {
        told += &format!(
            " They have the note {} open (noteId {id}, updatedAt {at}).",
            json!(title)
        );
        if let Some(text) = selection.filter(|text| !text.trim().is_empty()) {
            told += &format!(
                " They selected this passage in it, which \"this\" most likely means: {}",
                json!(short(text, LONGEST_SELECTION))
            );
        }
    }
    format!("({told})")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_selection_is_told_only_with_its_note_and_never_whole() {
        let long = "é".repeat(5_000);
        assert!(!now("the whole library", None, Some("secret")).contains("secret"));
        let told = now(
            "the whole library",
            Some(("n", "A \"b\"", "t")),
            Some(&long),
        );
        assert!(told.contains(r#""A \"b\"""#) && told.contains("noteId n"));
        assert_eq!(told.matches('é').count(), LONGEST_SELECTION);
    }

    #[test]
    fn the_guide_carries_the_language_and_the_standing_instructions() {
        let told = guide("fr", "2027-01-01", " Use tables. ");
        assert!(told.contains("in French") && told.ends_with("Use tables.)"));
        assert!(guide("en", "2027-01-01", "").ends_with("in English.)"));
    }
}
