//! Search box grammar shared by the webview and native MCP reads.
//! Name resolution stays with the caller so the UI can use its own collation.
use crate::unicode::{is_js_whitespace as space, is_mention_word, js_trim};
use chrono::{Days, NaiveDate};
use serde::{Deserialize, Serialize};

/// `bm25` column weights in schema order: title, plain_text, tags, course,
/// attachments. Attachments sit *below* body weight on purpose: the column
/// holds a handful of filenames, and bm25's length normalisation already
/// flatters a hit in a short field without any help from us.
pub const NOTE_BM25_WEIGHTS: [f64; 5] = [10.0, 1.0, 6.0, 3.0, 0.5];

/// `bm25` column weights in schema order: title, details, course. A task title
/// is short and deliberate, so a hit there should outrank one buried in notes.
pub const TASK_BM25_WEIGHTS: [f64; 3] = [10.0, 1.0, 3.0];

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NoteSearchTerm {
    pub text: String,
    pub phrase: bool,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct NoteTextExpression {
    pub groups: Vec<Vec<NoteSearchTerm>>,
    pub exclude: Vec<NoteSearchTerm>,
}

#[derive(Serialize)]
pub struct NameFilter {
    pub key: String,
    pub value: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedQuery {
    pub unresolved: Vec<NameFilter>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_expression: Option<NoteTextExpression>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub has: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
}

// Keep key:"two words" together. An unfinished standalone phrase consumes
// the rest of the line, so its words remain searchable while typing.
fn tokens(mut input: &str) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        input = input.trim_start_matches(space);
        if input.is_empty() {
            return None;
        }
        let first = input.find(|c| space(c) || c == '"').unwrap_or(input.len());
        let mut end = first;
        if let Some(rest) = input[first..].strip_prefix('"') {
            end = match rest.find('"') {
                Some(close) if rest[close + 1..].chars().next().is_none_or(space) => {
                    first + close + 2
                }
                None if matches!(&input[..first], "" | "-") => input.len(),
                _ => input.find(space).unwrap_or(input.len()),
            };
        }
        let (token, tail) = input.split_at(end);
        input = tail;
        Some(token)
    })
}

fn quoted(token: &str) -> Option<&str> {
    token
        .strip_prefix('"')?
        .strip_suffix('"')
        .filter(|s| !s.contains('"'))
}

fn term(token: &str) -> NoteSearchTerm {
    let phrase = quoted(token);
    NoteSearchTerm {
        text: phrase.unwrap_or(token).into(),
        phrase: phrase.is_some(),
    }
}

fn searchable(c: char) -> bool {
    (is_mention_word(c) && c != '_')
        || matches!(c as u32, 0xe000..=0xf8ff | 0xf0000..=0xffffd | 0x100000..=0x10fffd)
}

fn expression(words: Vec<&str>) -> NoteTextExpression {
    let mut result = NoteTextExpression::default();
    // None marks a potential OR operator. Filters and exclusions apply to all branches.
    let mut positive = Vec::new();
    for token in words {
        let operand = token.strip_prefix('-').unwrap_or(token);
        if let Some(open) = operand
            .strip_prefix('"')
            .filter(|s| !s.contains('"') && !js_trim(s).is_empty())
        {
            positive.extend(
                open.split(space)
                    .filter(|s| !s.is_empty())
                    .map(|s| Some(term(s))),
            );
        } else if token.starts_with('-')
            && operand.chars().any(searchable)
            && (!operand.starts_with('"') || quoted(operand).is_some())
        {
            result.exclude.push(term(operand));
        } else if token == "OR" {
            positive.push(None);
        } else if quoted(token).is_some() {
            positive.push(Some(term(token)));
        } else {
            // Unknown facets, including pasted URLs, stay in the text.
            positive.extend(
                token
                    .split(space)
                    .filter(|s| !s.is_empty())
                    .map(|s| Some(term(s))),
            );
        }
    }
    let mut group = Vec::new();
    let mut left = false;
    let mut items = positive.into_iter().peekable();
    while let Some(item) = items.next() {
        let operator = item.is_none();
        if operator && left && matches!(items.peek(), Some(Some(_))) {
            result.groups.push(std::mem::take(&mut group));
        } else {
            group.push(item.unwrap_or_else(|| term("OR")));
        }
        left = !operator;
    }
    if !group.is_empty() {
        result.groups.push(group);
    }
    result
}

// Match JS ISO date parsing, including overflow of days 29–31 in short months.
fn date(value: &str) -> Option<NaiveDate> {
    if value.len() != 10
        || !value.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
    {
        return None;
    }
    let day = value[8..].parse::<u64>().ok()?;
    if !(1..=31).contains(&day) {
        return None;
    }
    NaiveDate::from_ymd_opt(value[..4].parse().ok()?, value[5..7].parse().ok()?, 1)?
        .checked_add_days(Days::new(day - 1))
}

impl ParsedQuery {
    fn filter(&mut self, token: &str) -> bool {
        let Some((key, raw)) = token.split_once(':') else {
            return false;
        };
        let value = quoted(raw).unwrap_or(raw);
        if value.is_empty() || value.starts_with('"') {
            return false;
        }
        let key = key.to_lowercase();
        match key.as_str() {
            "course" | "tag" | "topic" | "prof" | "semester" | "type" | "exam" | "author"
            | "source" => self.unresolved.push(NameFilter {
                key,
                value: value.into(),
            }),
            "has" if matches!(value, "image" | "drawing" | "table" | "attachment") => {
                self.has.push(value.into())
            }
            "is" if value == "pinned" => self.pinned = Some(true),
            "is" if matches!(value, "archived" | "trashed") => self.scope = Some(value.into()),
            "after" | "before" | "on" => {
                let Some(day) = date(value) else {
                    return false;
                };
                let start = format!("{day}T00:00:00.000Z");
                if key == "before" {
                    self.created_before = Some(start);
                } else {
                    self.created_after = Some(start);
                }
                if key == "on" {
                    self.created_before = Some(format!("{day}T23:59:59.999Z"));
                }
            }
            _ => return false,
        }
        true
    }
}

pub fn parse(input: &str) -> ParsedQuery {
    let mut query = ParsedQuery::default();
    let words: Vec<_> = tokens(input).filter(|token| !query.filter(token)).collect();
    if !words.is_empty() {
        let expr = expression(words);
        let text = expr
            .groups
            .iter()
            .flatten()
            .map(|t| t.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        let text = js_trim(&text);
        if !text.is_empty() {
            query.text = Some(text.into());
        }
        query.text_expression = Some(expr);
    }
    query
}
