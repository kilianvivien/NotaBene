//! The agent's turn policy. Hosts keep credentials, document bodies and
//! editor handles. The state passed between turns contains only counters,
//! interned call identities, plan changes and version receipts.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub mod advice;
pub mod prompts;
pub use advice::advice;
pub use prompts::{prompt, skill};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    tokens_used: u64,
    tool_calls: usize,
    questions: usize,
    condensations: usize,
    since_summary: usize,
    remaining: BTreeSet<String>,
    planned: bool,
    failures: BTreeMap<usize, usize>,
    reads: BTreeMap<usize, usize>,
    written: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Call {
    tool: String,
    key: usize,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Outcome {
    #[serde(flatten)]
    call: Call,
    ok: bool,
    #[serde(default)]
    model_tokens: u64,
    // A successful write or read, or the actual version in a conflict.
    revision: Option<(String, String)>,
    code: Option<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Event {
    Start {
        changes: BTreeSet<String>,
    },
    Check {
        input: u64,
        output: u64,
        ceiling: u64,
        condense_at: u64,
        entries: usize,
        expired: bool,
    },
    Summary {
        cost: u64,
    },
    Decision {
        cost: u64,
        action: String,
        can_ask: bool,
        ceiling: usize,
        calls: Vec<Call>,
    },
    Results {
        outcomes: Vec<Outcome>,
    },
}

pub const READS: &[&str] = &[
    "get_app_state",
    "list_courses",
    "list_tags",
    "list_notes",
    "search_notes",
    "read_note",
    "list_tasks",
    "list_annotations",
    "read_attachment",
    "list_versions",
    "read_version",
    "find_mentions",
    "find_related",
    "define",
    "review_lecture",
];

impl Run {
    fn advance(&mut self, event: Event) -> Value {
        match event {
            Event::Start { changes } => {
                self.planned = !changes.is_empty();
                self.remaining = changes;
                json!({"action":"next"})
            }
            Event::Check {
                input,
                output,
                ceiling,
                condense_at,
                entries,
                expired,
            } => {
                if expired {
                    return json!({"action":"time"});
                }
                if input > condense_at && self.since_summary >= 3 && entries > 2 {
                    return json!({"action":"condense"});
                }
                if self
                    .tokens_used
                    .saturating_add(input)
                    .saturating_add(output)
                    > ceiling
                {
                    return json!({"action":"tokens"});
                }
                json!({"action":"decide"})
            }
            Event::Summary { cost } => {
                self.tokens_used = self.tokens_used.saturating_add(cost);
                self.since_summary = 0;
                self.condensations += 1;
                json!({"action":"next"})
            }
            Event::Decision {
                cost,
                action,
                can_ask,
                ceiling,
                calls,
            } => {
                self.tokens_used = self.tokens_used.saturating_add(cost);
                match action.as_str() {
                    "done" => return json!({"action":"done"}),
                    "ask" if can_ask && self.questions < 2 => {
                        self.questions += 1;
                        return json!({"action":"ask"});
                    }
                    "ask" => return json!({"action":"decline"}),
                    _ => {}
                }
                let mut seen = BTreeSet::new();
                let indices: Vec<_> = calls
                    .iter()
                    .enumerate()
                    .filter(|(_, call)| seen.insert(call.key))
                    .map(|(i, _)| i)
                    .take(ceiling.saturating_sub(self.tool_calls))
                    .collect();
                if indices.is_empty() {
                    return json!({"action":"tools"});
                }
                let parallel = indices.len() > 1
                    && indices
                        .iter()
                        .all(|i| READS.contains(&calls[*i].tool.as_str()));
                self.tool_calls += indices.len();
                json!({"action":"execute","indices":indices,"parallel":parallel})
            }
            Event::Results { outcomes } => {
                self.since_summary += outcomes.len();
                let mut stuck = None;
                let mut stop = None;
                let mut notes = Vec::new();
                for (i, outcome) in outcomes.into_iter().enumerate() {
                    let tool = outcome.call.tool.as_str();
                    let key = outcome.call.key;
                    let read = READS.contains(&tool);
                    self.tokens_used = self.tokens_used.saturating_add(outcome.model_tokens);
                    if !outcome.ok
                        && matches!(
                            outcome.code.as_deref(),
                            Some("cancelled" | "budget_exhausted" | "scope_denied")
                        )
                    {
                        stop.get_or_insert(i);
                    }
                    let mut failed = 0;
                    let mut reread = 0;
                    if outcome.ok {
                        self.failures.remove(&key);
                        if read {
                            let count = self.reads.entry(key).or_default();
                            *count += 1;
                            reread = *count;
                        } else {
                            self.reads.clear();
                            self.remaining.remove(tool);
                            if let Some((id, version)) = &outcome.revision {
                                self.written.insert(id.clone(), version.clone());
                            }
                        }
                    } else {
                        let count = self.failures.entry(key).or_default();
                        *count += 1;
                        failed = *count;
                    }
                    if failed >= 3 || reread >= 4 {
                        stuck = Some(tool.to_owned());
                    }
                    let own = outcome
                        .revision
                        .as_ref()
                        .filter(|(id, version)| self.written.get(id) == Some(version));
                    let note = if failed > 1 {
                        Some(format!("This exact call has now failed {failed} times with the same arguments. Read the error and change the arguments, or finish with outcomeAchieved false and say what went wrong. Sending it unchanged again ends the run."))
                    } else if reread > 1 {
                        Some(format!("You have made this exact read {reread} times and nothing has changed since, so its answer is the same. Use it: make the next change the plan needs, or — if the instruction is done — call finish."))
                    } else if outcome.ok && tool == "read_note" && own.is_some() {
                        Some("You changed this note earlier in this run, and this is the result: what it says now is your own work, not how you found it.".into())
                    } else if outcome.code.as_deref() == Some("conflict") {
                        own.map(|(_,version)|format!("Nobody else changed this note: you did, earlier in this run. If this change is still needed, send it with baseUpdatedAt {version}."))
                    } else if self.planned && self.remaining.is_empty() && read && outcome.ok {
                        Some("Every change the approved plan calls for has succeeded. Changes recorded for the student’s review do not show in reads yet, so a read cannot confirm them. Unless the instruction still needs something, call finish now.".into())
                    } else {
                        None
                    };
                    notes.push(note);
                }
                json!({"action":"next","notes":notes,"stuck":stuck,"stop":stop})
            }
        }
    }
}

#[derive(Deserialize)]
struct Step {
    #[serde(default)]
    state: Run,
    event: Event,
}

pub fn step(input: &str) -> Result<String, String> {
    let Step { mut state, event } = serde_json::from_str(input).map_err(|e| e.to_string())?;
    let effect = state.advance(event);
    Ok(json!({"state":state,"effect":effect}).to_string())
}

pub mod decision;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_run_has_no_window_dependency_and_never_resumes_another_runs_counts() {
        let start = step(r#"{"event":{"kind":"start","changes":["update_note"]}}"#).unwrap();
        let initial: Value = serde_json::from_str(&start).unwrap();
        let mut state = initial["state"].clone();
        for n in 1..=4 {
            let input = json!({"state":state,"event":{"kind":"results","outcomes":[{"key":1,"tool":"read_note","ok":true}]}});
            let result: Value = serde_json::from_str(&step(&input.to_string()).unwrap()).unwrap();
            assert_eq!(result["effect"]["stuck"].is_string(), n == 4);
            state = result["state"].clone();
        }
        assert_eq!(initial["state"]["reads"], json!({}));
    }
}
