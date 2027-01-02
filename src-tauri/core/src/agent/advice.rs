//! What to do after a refusal. The messages say what was wrong. A model that
//! is not told the way out sends the same call again, or gives up. One table
//! serves the in-app agent, the student's own and the external server.
use serde_json::Value;

/// The next step after a refused call, or nothing where the message says it.
pub fn advice(code: &str, message: &str, details: &Value) -> Option<String> {
    let says = |text: &str| message.contains(text);
    let fixed = match code {
        "conflict" => return conflict(message, details),
        "not_found" if says("list_courses") => return None,
        "not_found" if says("no note ") || says("none of those notes") => {
            "A title is not an id. Take the id from list_notes or search_notes, exactly as written, or leave this note out."
        }
        "not_found" if says("no task ") => {
            "A title is not an id. Take the id from list_tasks, exactly as written."
        }
        "not_found" if says("no course ") || says("no section ") => {
            "A name is not an id. list_courses gives the id of each course and of its sections."
        }
        "not_found" if says("no tag ") => {
            "list_tags gives the id of each tag. To put a tag on notes, pass its name in add."
        }
        "not_found" if says("no snapshot ") => {
            "list_versions gives the ids of this note's saved versions."
        }
        "not_found" if says("no attachment ") => {
            "list_annotations gives the ids of this note's attachments."
        }
        "not_found" if says("attachment_missing") => {
            "The file itself is missing on this Mac. Do not try again: go on without it and say so."
        }
        "not_found" if says("Image not found") => {
            "read_note lists the note's images with their assetId and occurrence."
        }
        "invalid_input" if says("each note may appear only once") => {
            "List each note once. A second change to the same note is a second call."
        }
        "invalid_input" if says("already in Trash") => {
            "Leave that note out and send the others again. restore_notes brings it back if it is needed."
        }
        "invalid_input" if says("is not in Trash") => {
            "That note is not in Trash, so there is nothing to restore. Leave it out."
        }
        "invalid_input" if says("a section requires a course") => {
            "Send courseId together with sectionId. list_courses shows which course has the section."
        }
        "invalid_input" if says("cannot link to itself") => {
            "Leave out the link whose source and target are the same note, and send the others."
        }
        "invalid_input" if says("at least two notes to merge") => {
            "One note alone has nothing to merge with. Leave it as it is."
        }
        "invalid_input" if says("top-level task can repeat") => {
            "Leave out recurrence for a subtask, or leave out parentId."
        }
        "invalid_input" if says("cannot have subtasks of its own") => {
            "Use the top-level task as parentId. Subtasks are one level deep."
        }
        "invalid_input" if says("with subtasks cannot become one") => {
            "Leave parentId out: this task stays at the top level."
        }
        "invalid_input" if says("expected array to have <=") => {
            "The list is too long for one call. Send it in several calls, each within the limit."
        }
        "invalid_input" if says("dueBefore: Invalid ISO datetime") => {
            "Write dueBefore with its time and zone, like 2026-10-05T14:00:00Z."
        }
        "invalid_input" if says("dueAt: Invalid input") || says("remindAt: Invalid input") => {
            "Write a day as 2026-10-05 or a time as 2026-10-05T14:00, with no zone."
        }
        "storage_failed" => {
            "NotaBene could not save or read. Try once more at most, then stop and say so."
        }
        _ => return None,
    };
    Some(fixed.into())
}

fn conflict(message: &str, details: &Value) -> Option<String> {
    if message.contains("Read it again") {
        return None;
    }
    let now = details["actualUpdatedAt"].as_str();
    Some(match now {
        Some(now) if details["taskId"].is_string() => format!(
            "Nothing was written. The task is now at {now}. Look at it with list_tasks and, if the change is still right, send it with that baseUpdatedAt."
        ),
        Some(now) if details["noteId"].is_string() => format!(
            "Nothing was written. The note is now at {now}. To file, tag or archive it, send the call again with that baseUpdatedAt. For its text, a merge or Trash, read it again first."
        ),
        _ if message.contains("changed after it was read") => {
            "Nothing was written. Read or list it again and send the call with its current updatedAt.".into()
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_conflict_names_the_version_to_send() {
        let details = json!({"noteId":"n","actualUpdatedAt":"2026-01-02T00:00:00.000Z"});
        let said = advice("conflict", "the note changed after it was read", &details).unwrap();
        assert!(said.contains("2026-01-02T00:00:00.000Z"));
        assert!(said.contains("read it again first"));
    }

    #[test]
    fn a_message_that_says_it_already_is_left_alone() {
        for (code, message) in [
            ("conflict", "The note changed after it was read, and nothing was changed. Read it again before retrying."),
            ("not_found", "no section x in that course. list_courses gives the sections of each course."),
            ("invalid_input", "fileName must not contain a path separator"),
            ("cancelled", "cancelled"),
        ] {
            assert_eq!(advice(code, message, &Value::Null), None, "{message}");
        }
    }
}
