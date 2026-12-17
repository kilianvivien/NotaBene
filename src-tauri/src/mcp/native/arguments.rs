//! Argument checks that answer as the webview's Zod schemas do.
//!
//! An MCP client sees one error shape whichever side ran the tool:
//! `invalid_input`, recoverable, the issues in `details`, and the first three
//! in the message with `invalidArguments`'s hints, because the message is
//! what a model reads. `src/lib/mcp/fixtures/tool-arguments.json` is produced
//! by the Zod schemas and checked against both sides.

use serde_json::{json, Value};

/// `z.string().datetime({ offset: true })`, exactly as Zod 4 writes it into
/// an issue. Compiled ASCII-only: Rust's `\d` is Unicode, JavaScript's is not.
pub(super) const DATETIME_PATTERN: &str = r"/^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)))$/";

/// `z.string().datetime()`, which takes only `Z`: the concurrency tokens'.
pub(super) const UTC_DATETIME_PATTERN: &str = r"/^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z))$/";

/// `TOOL_CALL_BOUNDS.items`: the longest list `overBounds` lets through.
pub(super) const MAX_LIST_ITEMS: usize = 20_000;

/// Zod's issues for one call, in the order it finds them. `aborted` is
/// Zod 4's own distinction: a type-level failure (an enum, a union, a
/// transform's issue) stops the object's refinements from running, while a
/// failed check (a length, a format, a bound) does not.
#[derive(Default)]
pub(super) struct Issues(Vec<Value>, bool);

fn path(field: &str, index: Option<usize>) -> Value {
    match index {
        Some(index) => json!([field, index]),
        None => json!([field]),
    }
}

fn quoted(values: &[&str]) -> String {
    values
        .iter()
        .map(|value| format!("\"{value}\""))
        .collect::<Vec<_>>()
        .join("|")
}

/// What a schema says about the lowest number it takes.
#[derive(Clone, Copy)]
pub(super) enum Min {
    /// `.positive()`
    Positive,
    /// `.nonnegative()` and `.min(n)`
    AtLeast(i64),
}

impl Issues {
    /// `z.string().min(1)`.
    pub fn non_empty(&mut self, field: &str, value: &str) {
        self.non_empty_at(field, None, value);
    }

    fn non_empty_at(&mut self, field: &str, index: Option<usize>, value: &str) {
        self.length(path(field, index), value, 1, None);
    }

    /// `z.string().min(min).max(max)`, counted in UTF-16 units as
    /// JavaScript counts them. A `.trim()` before it is the caller's.
    pub fn length(&mut self, path: Value, value: &str, min: usize, max: Option<usize>) {
        let length = value.encode_utf16().count();
        if length < min {
            self.0.push(json!({
                "origin":"string", "code":"too_small", "minimum":min, "inclusive":true,
                "path":path, "message":format!("Too small: expected string to have >={min} characters")
            }));
        } else if let Some(max) = max.filter(|max| length > *max) {
            self.0.push(json!({
                "origin":"string", "code":"too_big", "maximum":max, "inclusive":true,
                "path":path, "message":format!("Too big: expected string to have <={max} characters")
            }));
        }
    }

    /// `z.array(…).max(max)`. Zod reports nothing about the entries of a list
    /// that is too long, so the caller checks them only on `true`.
    pub fn items(&mut self, path: Value, count: usize, max: usize) -> bool {
        if count > max {
            self.0.push(json!({
                "origin":"array", "code":"too_big", "maximum":max, "inclusive":true,
                "path":path, "message":format!("Too big: expected array to have <={max} items")
            }));
            return false;
        }
        true
    }

    /// `z.array(…).min(min).max(max)`, as `items` for the upper bound.
    pub fn items_between(&mut self, path: Value, count: usize, min: usize, max: usize) -> bool {
        if !self.items(path.clone(), count, max) {
            return false;
        }
        if count < min {
            self.0.push(json!({
                "origin":"array", "code":"too_small", "minimum":min, "inclusive":true,
                "path":path, "message":format!("Too small: expected array to have >={min} items")
            }));
        }
        true
    }

    /// `z.string().nullable()` over whatever JSON the client sent.
    pub fn string_or_null(&mut self, path: Value, value: &Value) {
        let received = match value {
            Value::Null | Value::String(_) => return,
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::Array(_) => "array",
            Value::Object(_) => "object",
        };
        self.1 = true;
        self.0.push(json!({
            "expected":"string", "code":"invalid_type", "path":path,
            "message":format!("Invalid input: expected string, received {received}")
        }));
    }

    /// `z.enum(values).nullable()` over whatever JSON the client sent.
    pub fn choice_or_null(&mut self, path: Value, value: &Value, values: &[&str]) {
        match value {
            Value::Null => {}
            Value::String(text) => self.choice(path, text, values),
            _ => self.invalid_choice(path, values),
        }
    }

    /// A `superRefine` or `transform` issue.
    pub fn custom(&mut self, path: Value, message: String) {
        self.0
            .push(json!({"code":"custom", "message":message, "path":path}));
    }

    /// An issue that stops refinements: a union's or a transform's.
    pub fn abort(&mut self, issue: Value) {
        self.0.push(issue);
        self.1 = true;
    }

    /// Whether the object's refinements still run.
    pub fn refinable(&self) -> bool {
        !self.1
    }

    /// An optional `z.string().min(1)`.
    pub fn non_empty_if_present(&mut self, field: &str, value: Option<&str>) {
        if let Some(value) = value {
            self.non_empty(field, value);
        }
    }

    /// `z.array(z.string().min(1)).max(max)`: Zod checks the length first,
    /// and reports nothing else about a list that is too long.
    pub fn ids(&mut self, field: &str, values: Option<&[String]>, max: usize) {
        let Some(values) = values else { return };
        if !self.items(json!([field]), values.len(), max) {
            return;
        }
        for (index, value) in values.iter().enumerate() {
            self.non_empty_at(field, Some(index), value);
        }
    }

    /// `z.enum(values)`, optional.
    pub fn one_of(&mut self, field: &str, value: Option<&str>, values: &[&str]) {
        self.one_of_at(field, None, value, values);
    }

    /// `z.array(z.enum(values))`.
    pub fn each_one_of(&mut self, field: &str, items: Option<&[String]>, values: &[&str]) {
        for (index, item) in items.unwrap_or_default().iter().enumerate() {
            self.one_of_at(field, Some(index), Some(item), values);
        }
    }

    fn one_of_at(
        &mut self,
        field: &str,
        index: Option<usize>,
        value: Option<&str>,
        values: &[&str],
    ) {
        if let Some(value) = value {
            self.choice(path(field, index), value, values);
        }
    }

    /// `z.enum(values)` at any path.
    pub fn choice(&mut self, path: Value, value: &str, values: &[&str]) {
        if !values.contains(&value) {
            self.invalid_choice(path, values);
        }
    }

    fn invalid_choice(&mut self, path: Value, values: &[&str]) {
        self.1 = true;
        self.0.push(json!({
            "code":"invalid_value", "values":values, "path":path,
            "message":format!("Invalid option: expected one of {}", quoted(values))
        }));
    }

    /// `z.number().int()` with its bounds, optional.
    pub fn int(&mut self, field: &str, value: Option<i64>, min: Min, max: Option<i64>) {
        if let Some(value) = value {
            self.number(json!([field]), value, min, max);
        }
    }

    /// `z.number().int()` with its bounds, at any path.
    pub fn number(&mut self, path: Value, value: i64, min: Min, max: Option<i64>) {
        match min {
            Min::Positive if value <= 0 => self.0.push(json!({
                "origin":"number", "code":"too_small", "minimum":0, "inclusive":false,
                "path":path, "message":"Too small: expected number to be >0"
            })),
            Min::AtLeast(minimum) if value < minimum => self.0.push(json!({
                "origin":"number", "code":"too_small", "minimum":minimum, "inclusive":true,
                "path":path, "message":format!("Too small: expected number to be >={minimum}")
            })),
            _ => {
                if let Some(maximum) = max.filter(|maximum| value > *maximum) {
                    self.0.push(json!({
                        "origin":"number", "code":"too_big", "maximum":maximum, "inclusive":true,
                        "path":path, "message":format!("Too big: expected number to be <={maximum}")
                    }));
                }
            }
        }
    }

    /// `z.string().datetime({ offset: true })`, optional.
    pub fn datetime(&mut self, field: &str, value: Option<&str>) {
        if let Some(value) = value {
            self.datetime_at(json!([field]), value);
        }
    }

    /// `z.string().datetime({ offset: true })` at any path.
    pub fn datetime_at(&mut self, path: Value, value: &str) {
        if !is_datetime(value) {
            self.invalid_datetime(path, DATETIME_PATTERN);
        }
    }

    /// `z.string().datetime()`, `Z` only, at any path.
    pub fn utc_datetime_at(&mut self, path: Value, value: &str) {
        if !is_utc_datetime(value) {
            self.invalid_datetime(path, UTC_DATETIME_PATTERN);
        }
    }

    fn invalid_datetime(&mut self, path: Value, pattern: &str) {
        self.0.push(json!({
            "origin":"string", "code":"invalid_format", "format":"datetime",
            "pattern":pattern, "path":path, "message":"Invalid ISO datetime"
        }));
    }

    pub fn finish(self) -> Result<(), Value> {
        if self.0.is_empty() {
            return Ok(());
        }
        let said = self
            .0
            .iter()
            .take(3)
            .map(|issue| {
                let path = issue["path"].as_array().expect("every issue has a path");
                let place = path
                    .iter()
                    .map(|part| match part {
                        Value::String(text) => text.clone(),
                        other => other.to_string(),
                    })
                    .collect::<Vec<_>>()
                    .join(".");
                let message = issue["message"].as_str().unwrap_or_default();
                // `invalidArguments`'s hints for the two ids a model cannot invent.
                let hint = match path.last().and_then(Value::as_str) {
                    Some("baseUpdatedAt") => " — pass the updatedAt you were given when you last read, listed or changed it, exactly as it was written",
                    Some("attachmentId") => " — call list_annotations on the note for its attachments’ ids",
                    _ => "",
                };
                if place.is_empty() {
                    format!("{message}{hint}")
                } else {
                    format!("{place}: {message}{hint}")
                }
            })
            .collect::<Vec<_>>()
            .join("; ");
        Err(json!({
            "code":"invalid_input", "recoverable":true,
            "message":format!("invalid arguments — {said}"), "details":self.0
        }))
    }
}

/// What `executeToolHandler` says before any schema reads an oversized list.
pub(super) fn too_many(count: usize) -> Value {
    json!({
        "code":"invalid_input", "recoverable":true,
        "message":format!("the arguments are too large: a list of {count} entries (the limit is {MAX_LIST_ITEMS})")
    })
}

fn compile(literal: &str) -> regex::Regex {
    let source = literal
        .strip_prefix('/')
        .and_then(|source| source.strip_suffix('/'))
        .expect("a JavaScript regular expression literal");
    regex::Regex::new(&format!("(?-u){source}")).expect("Zod's datetime pattern compiles")
}

pub(super) fn is_datetime(value: &str) -> bool {
    static PATTERN: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| compile(DATETIME_PATTERN));
    PATTERN.is_match(value)
}

fn is_utc_datetime(value: &str) -> bool {
    static PATTERN: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| compile(UTC_DATETIME_PATTERN));
    PATTERN.is_match(value)
}

/// An instant Zod accepted, as the UTC millisecond form the store writes, so
/// comparing it with stored dates as text compares the instants.
pub(super) fn utc_millis(value: &str) -> Option<String> {
    let instant = chrono::DateTime::parse_from_rfc3339(value).ok()?;
    Some(
        instant
            .to_utc()
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_zods() {
        for good in [
            "2026-10-05T10:00:00+02:00",
            "2026-10-05T10:00:00.123456789Z",
            "2026-10-05T10:00:00-00:00",
            "2028-02-29T10:00:00Z",
            "0000-01-01T00:00:00Z",
            "2026-10-05T10:00:00+14:59",
        ] {
            assert!(is_datetime(good), "{good}");
            assert!(utc_millis(good).is_some(), "{good}");
        }
        for bad in [
            "2026-10-05T10:00Z",
            "2026-10-05T10:00:00+0200",
            "2026-02-30T10:00:00Z",
            "2026-10-05T10:00:00",
            "2026-10-05T24:00:00Z",
            "2026-10-05T23:59:60Z",
            "2026-10-05t10:00:00z",
            "2026-10-05T10:00:00+25:00",
            "2026-10-05T10:00:00+02",
            "٢٠٢٦-10-05T10:00:00Z",
        ] {
            assert!(!is_datetime(bad), "{bad}");
        }
        assert_eq!(
            utc_millis("2026-10-05T10:00:00+02:00").unwrap(),
            "2026-10-05T08:00:00.000Z"
        );
        assert_eq!(
            utc_millis("2026-10-05T10:00:00.123456789Z").unwrap(),
            "2026-10-05T10:00:00.123Z"
        );
    }
}
