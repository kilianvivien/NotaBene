//! Re-locate against the durable document. The student's blocks are never
//! rewritten and an audio anchor alone never identifies transcript prose.
use super::{Locator, ReviewItem};
use crate::{
    doc::AudioAnchor,
    js,
    unicode::{collapse_whitespace, js_trim},
};
use serde_json::{json, Value};
use std::ops::Range;

pub(crate) fn children(node: &Value) -> &[Value] {
    node["content"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

pub(crate) fn text(node: &Value) -> String {
    match node["type"].as_str() {
        Some("text") => node["text"].as_str().unwrap_or_default().into(),
        Some("hardBreak") => " ".into(),
        Some("wikiLink") => {
            let attrs = &node["attrs"];
            [&attrs["label"], &attrs["title"]]
                .into_iter()
                .find(|v| !v.is_null())
                .map(js::to_js_string)
                .unwrap_or_default()
        }
        _ => node["attrs"]["latex"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| children(node).iter().map(text).collect()),
    }
}

fn anchor(node: &Value) -> Option<AudioAnchor> {
    AudioAnchor::read(&node["attrs"]["audioAnchor"])
}

fn heading(node: &Value) -> Option<f64> {
    (node["type"] == "heading").then(|| {
        let level = &node["attrs"]["level"];
        if level.is_null() {
            1.0
        } else {
            js::to_number(level)
        }
    })
}

fn duration(line: &str) -> bool {
    let mut parts = line.split(' ').next().unwrap_or_default().split(':');
    let first = parts.next().unwrap_or_default();
    let digits = |s: &str| s.len() == 2 && s.bytes().all(|c| c.is_ascii_digit());
    !first.is_empty()
        && first.bytes().all(|c| c.is_ascii_digit())
        && parts.next().is_some_and(digits)
        && parts.next().is_none_or(digits)
        && parts.next().is_none()
}

pub(crate) fn sections(doc: &Value, headings: &[String]) -> Vec<(Range<usize>, String)> {
    let blocks = children(doc);
    let mut result = Vec::new();
    for (start, pair) in blocks.windows(2).enumerate() {
        if heading(&pair[0]) != Some(2.0)
            || !headings.iter().any(|h| h == js_trim(&text(&pair[0])))
            || pair[1]["type"] != "paragraph"
            || anchor(&pair[1]).is_some()
            || !duration(&text(&pair[1]))
        {
            continue;
        }
        let mut recording = None;
        let mut end = start + 2;
        for (i, block) in blocks.iter().enumerate().skip(end) {
            if heading(block).is_some_and(|level| level <= 2.0) {
                break;
            }
            if block["type"] != "paragraph" {
                continue;
            }
            if let Some(a) = anchor(block) {
                if recording.get_or_insert(a.recording_id.clone()) == &a.recording_id {
                    end = i + 1;
                }
            }
        }
        if let Some(id) = recording {
            result.push((start..end, id));
        }
    }
    result
}

struct Unit {
    top: usize,
    text: String,
    anchor: Option<AudioAnchor>,
}

fn collect(node: &Value, top: usize, units: &mut Vec<Unit>) {
    if matches!(
        node["type"].as_str(),
        Some("paragraph" | "heading" | "codeBlock" | "mathBlock")
    ) {
        let text = collapse_whitespace(js_trim(&text(node)), " ");
        if !text.is_empty() {
            units.push(Unit {
                top,
                text,
                anchor: anchor(node),
            });
        }
    } else {
        for child in children(node) {
            collect(child, top, units);
        }
    }
}

fn locate(units: &[Unit], target: &Locator) -> Option<usize> {
    let anchor = target.anchor.as_ref().and_then(AudioAnchor::read);
    units
        .iter()
        .enumerate()
        .filter_map(|(i, unit)| {
            let anchored = anchor.is_some() && unit.anchor == anchor;
            (anchored || unit.text == target.text).then_some((
                !anchored,
                i.abs_diff(target.index),
                i,
                unit.top,
            ))
        })
        .min()
        .map(|(_, _, _, top)| top)
}

fn offset(ms: u64) -> String {
    let s = ms / 1000;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
    } else {
        format!("{}:{:02}", s / 60, s % 60)
    }
}

pub(super) fn insert(
    doc: &mut Value,
    items: &[ReviewItem],
    recording: &str,
    headings: &[String],
    label: &str,
    skipped: &mut Vec<String>,
) -> Vec<String> {
    let mut points: Vec<_> = items
        .iter()
        .filter_map(|item| match item {
            ReviewItem::Missed {
                id,
                after,
                offset_ms,
                text,
            } => Some((*offset_ms, id, after, text)),
            _ => None,
        })
        .collect();
    if points.is_empty() {
        return Vec::new();
    }
    let sections = sections(doc, headings);
    let mut units = Vec::new();
    for (i, node) in children(doc).iter().enumerate() {
        if !sections.iter().any(|(range, _)| range.contains(&i)) {
            collect(node, i, &mut units);
        }
    }
    let mut slots = vec![Vec::new(); children(doc).len() + 1];
    let mut applied = Vec::new();
    points.sort_by_key(|point| point.0);
    for (ms, id, after, body) in points {
        let slot = if let Some(target) = after {
            let Some(top) = locate(&units, target) else {
                skipped.push(id.clone());
                continue;
            };
            top + 1
        } else {
            0
        };
        slots[slot].push(json!({
            "type":"callout","attrs":{"kind":"info"},"content":[{
                "type":"paragraph","attrs":{"audioAnchor":{"recordingId":recording,"offsetMs":ms}},
                "content":[{"type":"text","text":format!("{label} · {}",offset(ms)),"marks":[{"type":"bold"}]},
                           {"type":"text","text":format!(" — {body}")}]
            }]
        }));
        applied.push(id.clone());
    }
    if !applied.is_empty() {
        let blocks = doc["content"]
            .as_array_mut()
            .map(std::mem::take)
            .unwrap_or_default();
        let mut content = std::mem::take(&mut slots[0]);
        for (i, block) in blocks.into_iter().enumerate() {
            content.push(block);
            content.append(&mut slots[i + 1]);
        }
        doc["content"] = Value::Array(content);
    }
    applied
}

// Each folded byte maps to a whole source scalar, even when lowercasing
// expands it. All slice boundaries therefore remain valid UTF-8.
fn fold(s: &str) -> (String, Vec<Range<usize>>) {
    let mut out = String::new();
    let mut map = Vec::new();
    for (at, c) in s.char_indices() {
        let start = out.len();
        if js::is_space(c) {
            if out.is_empty() || out.ends_with(' ') {
                continue;
            }
            out.push(' ');
        } else if matches!(c, '’' | '‘' | '`') {
            out.push(char::from(39));
        } else {
            out.extend(c.to_lowercase());
        }
        map.extend(std::iter::repeat_n(
            at..at + c.len_utf8(),
            out.len() - start,
        ));
    }
    (out, map)
}

fn quote_range(body: &str, quote: &str) -> Option<Range<usize>> {
    let wanted = fold(quote.trim_matches(|c| js::is_space(c) || "\"«»“”.…".contains(c))).0;
    if wanted.encode_utf16().count() < 3 {
        return None;
    }
    let (folded, map) = fold(body);
    let at = folded.find(&wanted)?;
    Some(map[at].start..map[at + wanted.len() - 1].end)
}

fn mark(block: &mut Value, range: Range<usize>) {
    let mut cursor = 0;
    let mut content = Vec::new();
    for child in children(block) {
        let body = text(child);
        let from = range.start.saturating_sub(cursor);
        let to = range.end.saturating_sub(cursor).min(body.len());
        cursor += body.len();
        let mut marks = child["marks"].as_array().cloned().unwrap_or_default();
        if child["type"] != "text" || from >= to || marks.iter().any(|m| m["type"] == "highlight") {
            content.push(child.clone());
            continue;
        }
        let piece = |s: &str| {
            let mut n = child.clone();
            n["text"] = json!(s);
            n
        };
        if from > 0 {
            content.push(piece(&body[..from]));
        }
        let mut marked = piece(&body[from..to]);
        marks.push(json!({"type":"highlight","attrs":{"color":"var(--nb-mark-stressed)"}}));
        marked["marks"] = Value::Array(marks);
        content.push(marked);
        if to < body.len() {
            content.push(piece(&body[to..]));
        }
    }
    block["content"] = Value::Array(content);
}

pub(super) fn highlight(
    doc: &mut Value,
    items: &[ReviewItem],
    recording: &str,
    headings: &[String],
    prefixes: &[String],
    skipped: &mut Vec<String>,
) -> Vec<String> {
    let mut applied = Vec::new();
    if !items
        .iter()
        .any(|i| matches!(i, ReviewItem::Stressed { .. }))
    {
        return applied;
    }
    let own = children(doc).first().is_some_and(|first| {
        first["type"] == "paragraph"
            && prefixes
                .iter()
                .any(|prefix| text(first).starts_with(&format!("{prefix} ")))
            && children(first).iter().any(|n| n["type"] == "wikiLink")
    });
    let sections = sections(doc, headings);
    for item in items {
        let ReviewItem::Stressed {
            id,
            offset_ms,
            quote,
        } = item
        else {
            continue;
        };
        let found = children(doc).iter().enumerate().find_map(|(i, block)| {
            if block["type"] != "paragraph"
                || (!own
                    && !sections
                        .iter()
                        .any(|(r, key)| key == recording && r.contains(&i)))
            {
                return None;
            }
            let a = anchor(block)?;
            if a.recording_id != recording || a.offset_ms != *offset_ms {
                return None;
            }
            quote_range(&text(block), quote).map(|range| (i, range))
        });
        if let Some((i, range)) = found {
            mark(&mut doc["content"][i], range);
            applied.push(id.clone());
        } else {
            skipped.push(id.clone());
        }
    }
    applied
}
