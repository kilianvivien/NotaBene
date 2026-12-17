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

/// `TOOL_CALL_BOUNDS.items`: the longest list `overBounds` lets through.
pub(super) const MAX_LIST_ITEMS: usize = 20_000;

#[derive(Default)]
pub(super) struct Issues(Vec<Value>);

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
        if value.is_empty() {
            self.0.push(json!({
                "origin":"string", "code":"too_small", "minimum":1, "inclusive":true,
                "path":path(field, index), "message":"Too small: expected string to have >=1 characters"
            }));
        }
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
        if values.len() > max {
            self.0.push(json!({
                "origin":"array", "code":"too_big", "maximum":max, "inclusive":true,
                "path":[field], "message":format!("Too big: expected array to have <={max} items")
            }));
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
        if value.is_some_and(|value| !values.contains(&value)) {
            self.0.push(json!({
                "code":"invalid_value", "values":values, "path":path(field, index),
                "message":format!("Invalid option: expected one of {}", quoted(values))
            }));
        }
    }

    /// `z.number().int()` with its bounds, optional.
    pub fn int(&mut self, field: &str, value: Option<i64>, min: Min, max: Option<i64>) {
        let Some(value) = value else { return };
        match min {
            Min::Positive if value <= 0 => self.0.push(json!({
                "origin":"number", "code":"too_small", "minimum":0, "inclusive":false,
                "path":[field], "message":"Too small: expected number to be >0"
            })),
            Min::AtLeast(minimum) if value < minimum => self.0.push(json!({
                "origin":"number", "code":"too_small", "minimum":minimum, "inclusive":true,
                "path":[field], "message":format!("Too small: expected number to be >={minimum}")
            })),
            _ => {
                if let Some(maximum) = max.filter(|maximum| value > *maximum) {
                    self.0.push(json!({
                        "origin":"number", "code":"too_big", "maximum":maximum, "inclusive":true,
                        "path":[field], "message":format!("Too big: expected number to be <={maximum}")
                    }));
                }
            }
        }
    }

    /// `z.string().datetime({ offset: true })`, optional.
    pub fn datetime(&mut self, field: &str, value: Option<&str>) {
        if value.is_some_and(|value| !is_datetime(value)) {
            self.0.push(json!({
                "origin":"string", "code":"invalid_format", "format":"datetime",
                "pattern":DATETIME_PATTERN, "path":[field], "message":"Invalid ISO datetime"
            }));
        }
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
                format!("{place}: {message}{hint}")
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

fn is_datetime(value: &str) -> bool {
    static PATTERN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        let source = DATETIME_PATTERN
            .strip_prefix('/')
            .and_then(|source| source.strip_suffix('/'))
            .expect("a JavaScript regular expression literal");
        regex::Regex::new(&format!("(?-u){source}")).expect("Zod's datetime pattern compiles")
    });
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
