//! The YAML block at the top of a Markdown note, read as far as notes need
//! (`src/lib/import/frontmatter.ts` before 1.8).
//!
//! Deliberately a small subset rather than a YAML dependency: `key: scalar`,
//! `key: [a, b]` and a block sequence of scalars cover what Obsidian, Notion
//! and NotaBene's own Markdown export write. Anything else — a nested map, a
//! multi-line string, an anchor — is not guessed at: the key is left out and
//! named in `unsupported`, so the preview can say what was lost.

use std::collections::HashMap;

use serde::Serialize;

use crate::js::is_line_terminator;
use crate::unicode::{is_js_whitespace, js_trim};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum FrontmatterValue {
    One(String),
    Many(Vec<String>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Frontmatter {
    pub data: HashMap<String, FrontmatterValue>,
    /// The note with the block removed.
    pub body: String,
    /// Keys that were present and could not be read, in the order found.
    pub unsupported: Vec<String>,
}

fn is_blank(character: char) -> bool {
    character == ' ' || character == '\t'
}

/// `/^---[ \t]*$/`.
fn is_open(line: &str) -> bool {
    line.strip_prefix("---")
        .is_some_and(|rest| rest.chars().all(is_blank))
}

/// `/^(?:---|\.\.\.)[ \t]*$/`.
fn is_close(line: &str) -> bool {
    is_open(line)
        || line
            .strip_prefix("...")
            .is_some_and(|rest| rest.chars().all(is_blank))
}

/// `.*$`: what `.` matches, to the end of the input.
fn dot_star(rest: &str) -> bool {
    !rest.chars().any(is_line_terminator)
}

/// `/^([A-Za-z_][\w -]*?)[ \t]*:(?:[ \t]+(.*))?$/` → `(name, raw)`.
fn key_line(line: &str) -> Option<(&str, &str)> {
    let colon = line.find(':')?;
    let (head, tail) = (&line[..colon], &line[colon + 1..]);
    let mut chars = head.chars();
    let first = chars.next()?;
    if !(first.is_ascii_alphabetic() || first == '_') {
        return None;
    }
    // The name may hold spaces but not tabs; tabs may only trail it.
    let name_end = head.trim_end_matches(is_blank).len();
    let name = &head[..name_end];
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ' ' || c == '-')
    {
        return None;
    }
    if tail.is_empty() {
        return Some((name, ""));
    }
    let value = tail.trim_start_matches(is_blank);
    if value.len() == tail.len() || !dot_star(value) {
        return None;
    }
    Some((name, value))
}

/// `/^[ \t]+-[ \t]+(.*)$|^-[ \t]+(.*)$/` → the item's text.
fn item_line(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches(is_blank).strip_prefix('-')?;
    let value = rest.trim_start_matches(is_blank);
    (value.len() < rest.len() && dot_star(value)).then_some(value)
}

/// `None` is a value this reader will not guess at.
fn scalar(raw: &str) -> Option<String> {
    let value = js_trim(raw);
    if value.is_empty() || value == "~" || value == "null" {
        return Some(String::new());
    }
    if value.starts_with('"') {
        return serde_json::from_str::<String>(value).ok();
    }
    if value.starts_with('\'') {
        if !value.ends_with('\'') || value.len() < 2 {
            return None;
        }
        return Some(value[1..value.len() - 1].replace("''", "'"));
    }
    // Block scalars, anchors, aliases, tags and maps are the parts left out.
    if value.starts_with(['|', '>', '&', '*', '!', '{']) {
        return None;
    }
    // An unquoted value may carry a trailing comment: `/[ \t]+#.*$/`.
    let mut cut = value.len();
    let mut run_start: Option<usize> = None;
    for (index, character) in value.char_indices() {
        if is_blank(character) {
            run_start.get_or_insert(index);
        } else {
            if character == '#' {
                if let Some(start) = run_start {
                    if dot_star(&value[index..]) {
                        cut = start;
                        break;
                    }
                }
            }
            run_start = None;
        }
    }
    Some(js_trim(&value[..cut]).to_owned())
}

/// `[a, "b, c", 'd']` — split on commas outside quotes.
fn flow_sequence(raw: &str) -> Option<Vec<String>> {
    let trimmed = js_trim(raw);
    let inner = &trimmed[1..trimmed.len() - 1];
    let mut items: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for character in inner.chars() {
        if let Some(open) = quote {
            current.push(character);
            if character == open {
                quote = None;
            }
        } else if character == '"' || character == '\'' {
            quote = Some(character);
            current.push(character);
        } else if character == ',' {
            items.push(std::mem::take(&mut current));
        } else if character == '[' || character == '{' {
            return None;
        } else {
            current.push(character);
        }
    }
    if quote.is_some() {
        return None;
    }
    if !js_trim(&current).is_empty() {
        items.push(current);
    }
    let mut values = Vec::with_capacity(items.len());
    for item in &items {
        values.push(scalar(item)?);
    }
    values.retain(|value| !value.is_empty());
    Some(values)
}

/// `markdown.replace(/^﻿/, '').replace(/\r\n?/g, '\n')`.
pub fn normalize_newlines(text: &str) -> String {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(character);
        }
    }
    out
}

pub fn parse_frontmatter(markdown: &str) -> Frontmatter {
    let text = normalize_newlines(markdown);
    let lines: Vec<&str> = text.split('\n').collect();
    let none = |text: &str| Frontmatter {
        data: HashMap::new(),
        body: text.to_owned(),
        unsupported: Vec::new(),
    };
    if !is_open(lines[0]) {
        return none(&text);
    }
    // An opening fence with no close is a horizontal rule, not metadata.
    let Some(end) = lines
        .iter()
        .enumerate()
        .skip(1)
        .find(|(_, line)| is_close(line))
        .map(|(index, _)| index)
    else {
        return none(&text);
    };

    let mut data: HashMap<String, FrontmatterValue> = HashMap::new();
    let mut unsupported: Vec<String> = Vec::new();
    let mark = |unsupported: &mut Vec<String>, name: &str| {
        if !unsupported.iter().any(|known| known == name) {
            unsupported.push(name.to_owned());
        }
    };
    let mut list_key: Option<String> = None;

    for line in &lines[1..end] {
        if js_trim(line).is_empty() || line.trim_start_matches(is_js_whitespace).starts_with('#') {
            continue;
        }

        if let (Some(item), Some(key)) = (item_line(line), list_key.clone()) {
            let value = scalar(item);
            match (value, data.get_mut(&key)) {
                (Some(value), Some(FrontmatterValue::Many(list))) => {
                    if !value.is_empty() {
                        list.push(value);
                    }
                }
                _ => {
                    mark(&mut unsupported, &key);
                    data.remove(&key);
                    list_key = None;
                }
            }
            continue;
        }

        let parsed = key_line(line);
        let indented = line.chars().next().is_some_and(is_js_whitespace);
        let Some((name, raw)) = parsed.filter(|_| !indented) else {
            // Indented content that is not a list item belongs to a nested map.
            if let Some(key) = list_key.take() {
                mark(&mut unsupported, &key);
                data.remove(&key);
            }
            continue;
        };

        let name = js_trim(name).to_owned();
        let raw = js_trim(raw);
        list_key = None;
        if raw.is_empty() {
            // Either a block sequence follows, or nothing does.
            data.insert(name.clone(), FrontmatterValue::Many(Vec::new()));
            list_key = Some(name);
            continue;
        }
        if raw.starts_with('[') {
            match raw.ends_with(']').then(|| flow_sequence(raw)).flatten() {
                Some(values) => {
                    data.insert(name, FrontmatterValue::Many(values));
                }
                None => mark(&mut unsupported, &name),
            }
            continue;
        }
        match scalar(raw) {
            Some(value) => {
                data.insert(name, FrontmatterValue::One(value));
            }
            None => mark(&mut unsupported, &name),
        }
    }

    // `key:` with nothing under it is an empty value, not an empty list.
    for value in data.values_mut() {
        if matches!(value, FrontmatterValue::Many(list) if list.is_empty()) {
            *value = FrontmatterValue::One(String::new());
        }
    }

    let body = lines[end + 1..].join("\n");
    Frontmatter {
        data,
        body: body.trim_start_matches('\n').to_owned(),
        unsupported,
    }
}

/// A field as a list, whether it was written as one or as a single value —
/// `tags: physics` and `tags: [physics]` mean the same thing. A string is
/// split where `separator` says, and each piece trimmed; empty pieces go.
pub fn frontmatter_list(
    value: Option<&FrontmatterValue>,
    separator: impl Fn(char) -> bool,
) -> Vec<String> {
    match value {
        None => Vec::new(),
        Some(FrontmatterValue::Many(list)) => list.clone(),
        Some(FrontmatterValue::One(text)) => text
            .split(separator)
            .map(|entry| js_trim(entry).to_owned())
            .filter(|entry| !entry.is_empty())
            .collect(),
    }
}

/// `/[,\s]+/`: how tags are split, the way Obsidian reads them.
pub fn tag_separator(character: char) -> bool {
    character == ',' || is_js_whitespace(character)
}

pub fn frontmatter_string(value: Option<&FrontmatterValue>) -> Option<String> {
    let text = match value? {
        FrontmatterValue::One(text) => text.as_str(),
        FrontmatterValue::Many(list) => list.first()?.as_str(),
    };
    let trimmed = js_trim(text);
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(value: &str) -> FrontmatterValue {
        FrontmatterValue::One(value.into())
    }

    #[test]
    fn reads_scalars_lists_and_comments() {
        let parsed = parse_frontmatter(
            "\u{FEFF}---\r\ntitle: \"Week 4\"\r\ntags: [a, 'b, c']\r\nalias:\r\n  - x\r\n  - y\r\nnote: plain # comment\r\n---\r\n\r\nBody",
        );
        assert_eq!(parsed.data["title"], one("Week 4"));
        assert_eq!(
            parsed.data["tags"],
            FrontmatterValue::Many(vec!["a".into(), "b, c".into()])
        );
        assert_eq!(
            parsed.data["alias"],
            FrontmatterValue::Many(vec!["x".into(), "y".into()])
        );
        assert_eq!(parsed.data["note"], one("plain"));
        assert_eq!(parsed.body, "Body");
    }

    #[test]
    fn leaves_out_what_it_will_not_guess_at() {
        let parsed = parse_frontmatter("---\nmap:\n  inner: 1\nblock: |\nempty:\n---\nx");
        assert!(!parsed.data.contains_key("map"));
        assert!(!parsed.data.contains_key("block"));
        assert_eq!(parsed.data["empty"], one(""));
        assert_eq!(parsed.unsupported, vec!["map", "block"]);
    }

    #[test]
    fn treats_a_single_value_as_a_one_item_list() {
        assert_eq!(
            frontmatter_list(Some(&one("physics waves")), tag_separator),
            ["physics", "waves"]
        );
        assert_eq!(
            frontmatter_list(Some(&one("Ada Lovelace; Alan Turing")), |c| c == ';'),
            ["Ada Lovelace", "Alan Turing"]
        );
    }

    #[test]
    fn an_unclosed_fence_is_not_metadata() {
        let parsed = parse_frontmatter("---\ntitle: x\n");
        assert!(parsed.data.is_empty());
        assert_eq!(parsed.body, "---\ntitle: x\n");
    }
}
