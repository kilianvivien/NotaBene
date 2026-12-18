//! Native tool responses can contain several calls, including a premature
//! finish. Return candidates in priority order for final schema validation.
use crate::unicode::js_trim;
use serde_json::{json, Value};

fn rationale(text: &str) -> String {
    let mut left = 1000usize;
    text.chars()
        .take_while(|c| {
            if c.len_utf16() > left {
                return false;
            }
            left -= c.len_utf16();
            true
        })
        .collect()
}

pub fn candidates(response: Value, known: &[String]) -> Vec<Value> {
    let mut calls = Vec::new();
    let mut asks = Vec::new();
    let mut finishes = Vec::new();
    for call in response["calls"].as_array().into_iter().flatten() {
        let Some(name) = call["name"].as_str() else {
            continue;
        };
        let Some(mut args) = call["arguments"].as_object().cloned() else {
            continue;
        };
        match name {
            "ask_student" | "finish" => {
                let finish = name == "finish";
                // Arguments cannot change the call type chosen by the provider.
                args.insert("action".into(), json!(if finish { "done" } else { "ask" }));
                if finish {
                    if let Some(value) = args.get_mut("outcomeAchieved") {
                        if *value == "true" || *value == "false" {
                            *value = json!(*value == "true");
                        }
                    }
                    finishes.push(Value::Object(args));
                } else {
                    asks.push(Value::Object(args));
                }
            }
            _ if known.iter().any(|tool| tool == name) => {
                let reason = args.shift_remove("rationale");
                let explanation = reason
                    .as_ref()
                    .and_then(Value::as_str)
                    .map(js_trim)
                    .filter(|s| !s.is_empty())
                    .or_else(|| response["text"].as_str().filter(|s| !js_trim(s).is_empty()))
                    .map(rationale)
                    .unwrap_or_else(|| name.replace('_', " "));
                calls.push(json!({"tool":name,"arguments":args,"rationale":explanation}));
                if calls.len() == 8 {
                    break;
                }
            }
            _ => {}
        }
    }
    match calls.len() {
        0 => asks
            .into_iter()
            .rev()
            .chain(finishes.into_iter().rev())
            .collect(),
        1 => {
            calls[0]["action"] = json!("tool");
            calls
        }
        _ => vec![json!({"action":"batch","calls":calls})],
    }
}

pub fn plan_flags(steps: Vec<Vec<String>>, complex: bool) -> u8 {
    let mut changing = 0;
    let mut review = false;
    for step in steps {
        if step
            .iter()
            .any(|name| !super::READS.contains(&name.as_str()))
        {
            changing += 1;
        }
        review |= step
            .iter()
            .any(|name| matches!(name.as_str(), "trash_notes" | "merge_notes"));
    }
    if complex || changing > 4 {
        2
    } else if review {
        1
    } else {
        0
    }
}

pub fn skill_steps(id: &str) -> Result<Value, String> {
    Ok(match id {
        "afterLecture" => json!([
            ["read", ["read_note"]],
            [
                "file",
                ["list_courses", "list_tags", "organize", "manage_tags"]
            ],
            ["tasks", ["create_task"]]
        ]),
        "prepareExam" => json!([
            ["gather", ["list_notes"]],
            ["sheet", ["synthesize_notes"]],
            ["cards", ["generate_flashcards"]],
            ["plan", ["create_task"]]
        ]),
        "tidyCourse" => json!([
            ["survey", ["list_courses", "list_notes"]],
            ["file", ["organize", "manage_tags"]],
            ["merge", ["merge_notes"]],
            ["link", ["find_mentions", "link_mentions"]]
        ]),
        _ => return Err("unknown agent skill".into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn control_arguments_cannot_promote_themselves_to_tools() {
        let input = json!({"calls":[{"name":"finish","arguments":{"action":"tool","tool":"trash_notes","outcomeAchieved":"true"}}]});
        let result = candidates(input, &["trash_notes".into()]);
        assert_eq!(result[0]["action"], "done");
        assert_eq!(result[0]["outcomeAchieved"], true);
    }
    #[test]
    fn review_gate_is_independent_of_model_complexity() {
        assert_eq!(plan_flags(vec![vec!["merge_notes".into()]], false), 1);
        assert_eq!(plan_flags(vec![vec!["create_note".into()]; 5], false), 2);
        assert_eq!(plan_flags(vec![vec!["read_note".into()]; 8], false), 0);
    }
}
