//! The model an engine works with and how hard it thinks: what it offers, and
//! which one is on. Read from its session options by their category, since
//! each engine names them as it likes. Its other options stay its own.
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Plenty for a menu. An engine that lists more is cut off.
const MOST_CHOICES: usize = 200;
const LONGEST_NAME: usize = 200;

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpOptionKind"))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Model,
    Effort,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpChoice"))]
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Choice {
    pub value: String,
    pub name: String,
    pub description: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpOption"))]
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Setting {
    /// What the engine calls it.
    #[serde(skip)]
    pub id: String,
    pub kind: Kind,
    pub current: String,
    pub choices: Vec<Choice>,
}

/// What the student chose, now or in an earlier chat.
#[cfg_attr(test, derive(ts_rs::TS), ts(rename = "AcpPick"))]
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Pick {
    pub kind: Kind,
    pub value: String,
}

fn short(value: &Value) -> Option<String> {
    Some(value.as_str()?.chars().take(LONGEST_NAME).collect())
}

fn choices(listed: &Value) -> Vec<Choice> {
    let entries = listed.as_array().into_iter().flatten();
    // Engines may sort theirs into named groups.
    let flat = entries.flat_map(|entry| match entry["options"].as_array() {
        Some(group) => group.iter().collect::<Vec<_>>(),
        None => vec![entry],
    });
    flat.filter_map(|entry| {
        let value = entry["value"].as_str()?.to_owned();
        Some(Choice {
            name: short(&entry["name"]).unwrap_or_else(|| value.clone()),
            description: short(&entry["description"]),
            value,
        })
    })
    .take(MOST_CHOICES)
    .collect()
}

pub fn read(options: &Value) -> Vec<Setting> {
    let all = options.as_array().into_iter().flatten();
    let mut found: Vec<Setting> = Vec::new();
    for option in all {
        let kind = match option["category"].as_str() {
            Some("model") => Kind::Model,
            Some("thought_level") => Kind::Effort,
            _ => continue,
        };
        let (Some(id), Some(current)) = (option["id"].as_str(), option["currentValue"].as_str())
        else {
            continue;
        };
        let choices = choices(&option["options"]);
        // Nothing to choose from is not a choice.
        if choices.len() > 1 && !found.iter().any(|other| other.kind == kind) {
            found.push(Setting {
                id: id.into(),
                kind,
                current: current.into(),
                choices,
            });
        }
    }
    found.sort_by_key(|setting| setting.kind == Kind::Effort);
    found
}

/// The engine's name for the option, when the pick would change something.
pub fn wanted(settings: &[Setting], pick: &Pick) -> Option<String> {
    let setting = settings.iter().find(|setting| setting.kind == pick.kind)?;
    let offered = setting.choices.iter().any(|one| one.value == pick.value);
    (offered && setting.current != pick.value).then(|| setting.id.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn options_are_found_by_category_and_never_the_mode() {
        let listed = json!([
            {"id":"mode","category":"mode","currentValue":"ask","options":[{"value":"ask"},{"value":"auto"}]},
            {"id":"thinking","category":"thought_level","currentValue":"high",
             "options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]},
            {"id":"fast-mode","category":"speed","currentValue":"off","options":[{"value":"off"},{"value":"fast"}]},
            {"id":"model","category":"model","currentValue":"a","options":[
                {"group":"g","name":"Group","options":[{"value":"a","name":"A","description":"One"},{"value":"b"}]}]},
        ]);
        let found = read(&listed);
        let kinds: Vec<_> = found
            .iter()
            .map(|one| (one.kind, one.id.as_str()))
            .collect();
        assert_eq!(kinds, [(Kind::Model, "model"), (Kind::Effort, "thinking")]);
        assert_eq!(found[0].choices[1].name, "b");
        let pick = |kind, value: &str| Pick {
            kind,
            value: value.into(),
        };
        assert_eq!(wanted(&found, &pick(Kind::Model, "b")).unwrap(), "model");
        assert!(
            wanted(&found, &pick(Kind::Model, "a")).is_none(),
            "already on"
        );
        assert!(
            wanted(&found, &pick(Kind::Effort, "auto")).is_none(),
            "not offered"
        );
    }
}
