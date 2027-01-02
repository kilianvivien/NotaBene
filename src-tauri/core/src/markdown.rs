//! Markdown ↔ document, moved from `src/editor/markdown/index.ts` (plan §7
//! item 1).
//!
//! NotaBene's loss-aware dialect: what exports write and MCP tools read, plus
//! the Obsidian dialect importers read. The reader mirrors the TypeScript
//! regexes exactly — leftmost match, alternatives in order, and the
//! backtracking of `\s+(.+)$` — because a vault parsed natively must give the
//! document the webview would have. `src/lib/core/markdown.test.ts` runs the
//! TypeScript fixtures and a generated corpus through both.
//!
//! Hand-written rather than `regex`: the patterns are small, the WASM stays
//! smaller, and nothing here can backtrack exponentially. Inline parsing is
//! linear per candidate, quadratic at worst on adversarial input — exactly
//! as the regex it replaces — which the fuzz target bounds by input size.
//!
//! Two deliberate differences from TypeScript, both on input the editor never
//! writes: a `notabene-drawing` or `notabene-mindmap` block whose JSON is not
//! an object is read as a code block (TypeScript would build a node with
//! non-object attributes, which the contract then refuses), and the writer
//! repeats a heading's `#` at most six times (TypeScript throws on a negative
//! level and allocates without bound on a huge one).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::doc::{parse_json, DocNode, Mark, NoteDoc};
use crate::js::{is_line_terminator, number_value, string_or, stringify_object, to_number, truthy};
use crate::unicode::{is_js_whitespace, is_mention_word, js_trim};

/// How to read `[[a|b]]` (`MarkdownParseOptions.wikiLinks`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WikiDialect {
    /// `b` is the note id — what `doc_to_markdown` writes.
    #[default]
    NotaBene,
    /// `b` is a display alias; a folder prefix and `#heading` are dropped.
    Obsidian,
}

/// What a wiki link's target resolves to (`resolveWikiLink`).
pub struct ResolvedLink {
    pub title: String,
    pub note_id: Option<String>,
}

pub type Resolver<'a> = dyn FnMut(&str) -> ResolvedLink + 'a;

#[derive(Clone)]
struct Definition {
    note: String,
    endnote: bool,
}

struct Parser<'r, 'a> {
    dialect: WikiDialect,
    resolve: Option<&'r mut Resolver<'a>>,
}

type Definitions = HashMap<String, Definition>;

fn attrs(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Option<Map<String, Value>> {
    Some(
        entries
            .into_iter()
            .map(|(k, v)| (k.to_owned(), v))
            .collect(),
    )
}

fn node(kind: &str) -> DocNode {
    DocNode {
        kind: kind.to_owned(),
        attrs: None,
        content: None,
        marks: None,
        text: None,
    }
}

fn text_node(text: &str, marks: Vec<Mark>) -> DocNode {
    DocNode {
        text: Some(text.to_owned()),
        marks: (!marks.is_empty()).then_some(marks),
        ..node("text")
    }
}

fn mark(kind: &str, attributes: Option<Map<String, Value>>) -> Mark {
    Mark {
        kind: kind.to_owned(),
        attrs: attributes,
    }
}

// ---------------------------------------------------------------------------
// Regex mirrors
// ---------------------------------------------------------------------------

/// `\s+(.+)$` from `s`'s start: the captured group, as JavaScript's
/// backtracking finds it.
fn ws_then_rest(s: &str) -> Option<&str> {
    let mut whitespace = Vec::new();
    for (at, c) in s.char_indices() {
        if !is_js_whitespace(c) {
            break;
        }
        whitespace.push((at, c));
    }
    let (&(last_at, last), count) = (whitespace.last()?, whitespace.len());
    let rest = &s[last_at + last.len_utf8()..];
    if rest.chars().any(is_line_terminator) {
        return None;
    }
    if !rest.is_empty() {
        return Some(rest);
    }
    // `.+` takes back one whitespace character, if `\s+` can spare it and `.`
    // can match it.
    (count >= 2 && !is_line_terminator(last)).then(|| &s[last_at..])
}

fn all_whitespace(s: &str) -> bool {
    s.chars().all(is_js_whitespace)
}

fn skip_whitespace(s: &str) -> &str {
    s.trim_start_matches(is_js_whitespace)
}

/// `^(#{1,6})\s+` — the hashes, and what follows them.
fn heading_prefix(line: &str) -> Option<(usize, &str)> {
    let hashes = line.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &line[hashes..];
    rest.chars().next().filter(|&c| is_js_whitespace(c))?;
    Some((hashes, rest))
}

/// `^\s*[-*+]\s+(.+)$` (or with `[-*]` for a task) — the item's text.
fn bullet<'s>(line: &'s str, markers: &[u8]) -> Option<&'s str> {
    let rest = skip_whitespace(line);
    let first = *rest.as_bytes().first()?;
    if !markers.contains(&first) {
        return None;
    }
    ws_then_rest(&rest[1..])
}

/// `^\s*(\d+)[.)]\s+(.+)$`.
fn ordered(line: &str) -> Option<(&str, &str)> {
    let rest = skip_whitespace(line);
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let after = &rest[digits..];
    if !(after.starts_with('.') || after.starts_with(')')) {
        return None;
    }
    Some((&rest[..digits], ws_then_rest(&after[1..])?))
}

/// `^\s*[-*]\s+\[([ xX])\]\s+(.+)$` — checked, and the item's text.
fn task(line: &str) -> Option<(bool, &str)> {
    let rest = skip_whitespace(line);
    if !(rest.starts_with('-') || rest.starts_with('*')) {
        return None;
    }
    let after = &rest[1..];
    let open = skip_whitespace(after);
    if open.len() == after.len() || !open.starts_with('[') {
        return None;
    }
    let state = open[1..].chars().next()?;
    if !matches!(state, ' ' | 'x' | 'X') || !open[2..].starts_with(']') {
        return None;
    }
    Some((state != ' ', ws_then_rest(&open[3..])?))
}

/// `^```([\w-]*)\s*$` — the info string.
fn fence_open(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("```")?;
    let info = rest
        .bytes()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
        .count();
    all_whitespace(&rest[info..]).then_some(&rest[..info])
}

fn fence_close(line: &str) -> bool {
    line.strip_prefix("```").is_some_and(all_whitespace)
}

fn math_fence(line: &str) -> bool {
    line.strip_prefix("$$").is_some_and(all_whitespace)
}

/// `^(?:---+|\*\*\*+)\s*$`.
fn horizontal_rule(line: &str) -> bool {
    [b'-', b'*'].iter().any(|&marker| {
        let count = line.bytes().take_while(|&b| b == marker).count();
        count >= 3 && all_whitespace(&line[count..])
    })
}

/// `^!\[([^\]]*)\]\(asset:([^)]+)\)\s*$` — alt text and asset id.
fn asset_image(line: &str) -> Option<(&str, &str)> {
    let rest = line.strip_prefix("![")?;
    let close = rest.find(']')?;
    let alt = &rest[..close];
    let after = rest[close + 1..].strip_prefix("(asset:")?;
    let end = after.find(')')?;
    if end == 0 || !all_whitespace(&after[end + 1..]) {
        return None;
    }
    Some((alt, &after[..end]))
}

/// `^\[\^([^\]]+)\]:\s*(.*)$` — a footnote definition's label and text.
fn definition(line: &str) -> Option<(&str, &str)> {
    let rest = line.strip_prefix("[^")?;
    let close = rest.find(']')?;
    if close == 0 {
        return None;
    }
    let text = skip_whitespace(rest[close + 1..].strip_prefix(':')?);
    (!text.chars().any(is_line_terminator)).then_some((&rest[..close], text))
}

/// What ends a paragraph:
/// `^(#{1,6})\s+|^```|^\$\$\s*$|^>|^\s*[-*+]\s+|^\s*\d+[.)]\s+`.
fn breaks_paragraph(line: &str) -> bool {
    if heading_prefix(line).is_some()
        || line.starts_with("```")
        || math_fence(line)
        || line.starts_with('>')
    {
        return true;
    }
    let rest = skip_whitespace(line);
    let starts_with_space = |s: &str| s.chars().next().is_some_and(is_js_whitespace);
    if matches!(rest.as_bytes().first(), Some(b'-' | b'*' | b'+')) && starts_with_space(&rest[1..])
    {
        return true;
    }
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    digits > 0
        && matches!(rest.as_bytes().get(digits), Some(b'.' | b')'))
        && starts_with_space(&rest[digits + 1..])
}

/// One `\s*:?-{3,}:?\s*` cell of a table's divider line.
fn divider_cell(cell: &str) -> bool {
    let inner = js_trim(cell);
    let inner = inner.strip_prefix(':').unwrap_or(inner);
    let inner = inner.strip_suffix(':').unwrap_or(inner);
    inner.len() >= 3 && inner.bytes().all(|b| b == b'-')
}

/// The `| --- | --- |` line under a table's header. The fully piped form is
/// the only way to write a one-column table; a bare `---` is a rule.
fn is_table_divider(line: &str) -> bool {
    let s = js_trim(line);
    let fully_piped = s.len() >= 2
        && s.starts_with('|')
        && s.ends_with('|')
        && s[1..s.len() - 1].split('|').all(divider_cell);
    if fully_piped {
        return true;
    }
    let inner = s.strip_prefix('|').unwrap_or(s);
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    let pieces: Vec<&str> = inner.split('|').collect();
    pieces.len() >= 2 && pieces.iter().all(|piece| divider_cell(piece))
}

/// A table row's cells, split on unescaped pipes; `\|` carries one through.
fn cells(line: &str) -> Vec<String> {
    // `replace(/^\||\|$/g, '')`: one leading pipe, then one trailing pipe
    // that is not the leading one again.
    let trimmed = js_trim(line);
    let s = trimmed.strip_prefix('|').unwrap_or(trimmed);
    let s = s.strip_suffix('|').unwrap_or(s);
    let mut out = Vec::new();
    let mut start = 0;
    let bytes = s.as_bytes();
    for at in 0..bytes.len() {
        if bytes[at] == b'|' && (at == 0 || bytes[at - 1] != b'\\') {
            out.push(&s[start..at]);
            start = at + 1;
        }
    }
    out.push(&s[start..]);
    out.into_iter()
        .map(|cell| js_trim(cell).replace("\\|", "|"))
        .collect()
}

/// `^>\s?` removed.
fn unquote(line: &str) -> &str {
    let rest = &line[1..];
    match rest.chars().next() {
        Some(c) if is_js_whitespace(c) => &rest[c.len_utf8()..],
        _ => rest,
    }
}

/// `^>\s*\[!TOGGLE(?:\s+([^\]]+))?\]\s*$` with the `i` flag: `Some(label)`.
fn toggle_marker(line: &str) -> Option<Option<&str>> {
    let rest = skip_whitespace(line.strip_prefix('>')?);
    let rest = rest.strip_prefix("[!")?;
    let word = rest.get(..6)?;
    if !word.eq_ignore_ascii_case("toggle") {
        return None;
    }
    let rest = &rest[6..];
    let close = rest.find(']')?;
    if !all_whitespace(&rest[close + 1..]) {
        return None;
    }
    let inside = &rest[..close];
    if inside.is_empty() {
        return Some(None);
    }
    // `\s+([^\]]+)`: at least one space, then the label; the label takes a
    // space back when nothing else is left for it.
    let label = ws_then_label(inside)?;
    Some(Some(label))
}

/// `\s+([^\]]+)` over a string that holds no `]`.
fn ws_then_label(s: &str) -> Option<&str> {
    let spaces: Vec<(usize, char)> = s
        .char_indices()
        .take_while(|(_, c)| is_js_whitespace(*c))
        .collect();
    let &(last_at, last) = spaces.last()?;
    let rest = &s[last_at + last.len_utf8()..];
    if !rest.is_empty() {
        Some(rest)
    } else if spaces.len() >= 2 {
        Some(&s[last_at..])
    } else {
        None
    }
}

/// `^>\s*\[!([\w-]+)\]([+-]?)[ \t]*(.*)$` — kind, fold mark, inline text.
fn callout_marker(line: &str) -> Option<(&str, &str, &str)> {
    let rest = skip_whitespace(line.strip_prefix('>')?);
    let rest = rest.strip_prefix("[!")?;
    let kind = rest
        .bytes()
        .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
        .count();
    if kind == 0 {
        return None;
    }
    let after = rest[kind..].strip_prefix(']')?;
    let fold = if after.starts_with('+') || after.starts_with('-') {
        1
    } else {
        0
    };
    let text = after[fold..].trim_start_matches([' ', '\t']);
    if text.chars().any(is_line_terminator) {
        return None;
    }
    Some((&rest[..kind], &after[..fold], text))
}

/// Callout kinds from the wider Markdown world, onto NotaBene's three.
pub fn callout_kind(name: &str) -> &'static str {
    match name.to_lowercase().as_str() {
        "warn" | "warning" | "caution" | "attention" | "failure" | "fail" | "missing"
        | "danger" | "error" | "bug" => "warn",
        "important" => "important",
        _ => "info",
    }
}

/// `Physics/Week 4.md` → `Week 4`.
fn wiki_basename(target: &str) -> String {
    let last = target.rsplit('/').next().unwrap_or(target);
    let cut = last.len().saturating_sub(3);
    let stripped = match last.get(cut..) {
        Some(tail) if last.len() >= 3 && tail.eq_ignore_ascii_case(".md") => &last[..cut],
        _ => last,
    };
    js_trim(stripped).to_owned()
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

enum Inline<'s> {
    Wiki(&'s str, Option<&'s str>),
    Task(&'s str, &'s str),
    Link(&'s str, &'s str),
    Bold(&'s str),
    Highlight(&'s str),
    Code(&'s str),
    Math(&'s str),
    Italic(&'s str),
    Footnote(&'s str),
}

/// Where the next of each inline delimiter is. `[^\]]+` followed by something
/// that is not there fails at every `[` of a line of them, and finding the `]`
/// again from each one made 60 KB of `[[` take seconds, growing with its
/// square. Ordinary text is answered by a search and the last answer per
/// delimiter; once searching has covered a few times the text, that delimiter
/// gets a table and every answer is O(1). `src/editor/markdown` does the same.
struct Delimiters<'s> {
    source: &'s [u8],
    last: [Option<(usize, usize)>; DELIMITERS.len()],
    tables: [Option<Vec<u32>>; DELIMITERS.len()],
    searched: usize,
}

const DELIMITERS: [u8; 9] = [b']', b'|', b')', b'*', b'=', b'`', b'$', b'_', b'\n'];

impl<'s> Delimiters<'s> {
    fn new(source: &'s str) -> Self {
        Delimiters {
            source: source.as_bytes(),
            last: Default::default(),
            tables: Default::default(),
            searched: 0,
        }
    }

    fn next_of(&mut self, delimiter: u8, from: usize) -> usize {
        let source = self.source;
        if from >= source.len() {
            return source.len();
        }
        let slot = DELIMITERS
            .iter()
            .position(|&d| d == delimiter)
            .expect("a known delimiter");
        if let Some(table) = &self.tables[slot] {
            return table[from] as usize;
        }
        if let Some((last_from, last_at)) = self.last[slot] {
            if (last_from..=last_at).contains(&from) {
                return last_at;
            }
        }
        let at = source[from..]
            .iter()
            .position(|&b| b == delimiter)
            .map_or(source.len(), |at| from + at);
        self.last[slot] = Some((from, at));
        self.searched += at - from;
        if self.searched > 4 * source.len() + 256 {
            let mut table = vec![source.len() as u32; source.len() + 1];
            for at in (0..source.len()).rev() {
                table[at] = if source[at] == delimiter {
                    at as u32
                } else {
                    table[at + 1]
                };
            }
            self.tables[slot] = Some(table);
        }
        at
    }

    /// The text from `from` up to the first of `stop`, if it holds at least
    /// `min` bytes: `[^…]+` (or `*`) followed by whatever comes next.
    fn run_until(&mut self, from: usize, stop: &[u8], min: usize) -> Option<usize> {
        if from > self.source.len() {
            return None;
        }
        let end = stop
            .iter()
            .map(|&d| self.next_of(d, from))
            .min()
            .unwrap_or(self.source.len());
        (end - from >= min).then_some(end)
    }
}

/// The inline alternation at `i`, in the regex's order. Returns the token and
/// where it ends.
fn inline_at<'s>(s: &'s str, i: usize, stops: &mut Delimiters<'s>) -> Option<(Inline<'s>, usize)> {
    let rest = &s[i..];
    let first = *rest.as_bytes().first()?;
    if first == b'[' {
        if rest.starts_with("[[") {
            let start = i + 2;
            if let Some(end) = stops.run_until(start, &[b'|', b']'], 1) {
                if s[end..].starts_with('|') {
                    if let Some(alias_end) = stops.run_until(end + 1, &[b']'], 1) {
                        if s[alias_end..].starts_with("]]") {
                            return Some((
                                Inline::Wiki(&s[start..end], Some(&s[end + 1..alias_end])),
                                alias_end + 2,
                            ));
                        }
                    }
                } else if s[end..].starts_with("]]") {
                    return Some((Inline::Wiki(&s[start..end], None), end + 2));
                }
            }
        }
        if rest.starts_with("[task:") {
            let start = i + 6;
            if let Some(end) = stops.run_until(start, &[b'|', b']'], 1) {
                if s[end..].starts_with('|') {
                    let label_end = stops.run_until(end + 1, &[b']'], 0)?;
                    if s[label_end..].starts_with(']') {
                        return Some((
                            Inline::Task(&s[start..end], &s[end + 1..label_end]),
                            label_end + 1,
                        ));
                    }
                }
            }
        }
        if let Some(end) = stops.run_until(i + 1, &[b']'], 1) {
            if s[end..].starts_with("](") {
                if let Some(href_end) = stops.run_until(end + 2, &[b')'], 1) {
                    if s[href_end..].starts_with(')') {
                        return Some((
                            Inline::Link(&s[i + 1..end], &s[end + 2..href_end]),
                            href_end + 1,
                        ));
                    }
                }
            }
        }
        if rest.starts_with("[^") {
            if let Some(end) = stops.run_until(i + 2, &[b']'], 1) {
                if s[end..].starts_with(']') {
                    return Some((Inline::Footnote(&s[i + 2..end]), end + 1));
                }
            }
        }
        return None;
    }
    let mut delimited = |open: &str, stop: &[u8], close: &str| -> Option<(usize, usize)> {
        let start = i + open.len();
        let end = stops.run_until(start, stop, 1)?;
        s[end..].starts_with(close).then_some((start, end))
    };
    match first {
        b'*' => {
            if rest.starts_with("**") {
                if let Some((a, b)) = delimited("**", &[b'*'], "**") {
                    return Some((Inline::Bold(&s[a..b]), b + 2));
                }
            }
            delimited("*", &[b'*', b'\n'], "*").map(|(a, b)| (Inline::Italic(&s[a..b]), b + 1))
        }
        b'=' if rest.starts_with("==") => {
            delimited("==", &[b'='], "==").map(|(a, b)| (Inline::Highlight(&s[a..b]), b + 2))
        }
        b'`' => delimited("`", &[b'`'], "`").map(|(a, b)| (Inline::Code(&s[a..b]), b + 1)),
        b'$' => delimited("$", &[b'$', b'\n'], "$").map(|(a, b)| (Inline::Math(&s[a..b]), b + 1)),
        b'_' => {
            // Inside a word it is a letter like another: `my_var_name`.
            let word = |c: char| c != '_' && is_mention_word(c);
            if s[..i].chars().next_back().is_some_and(word) {
                return None;
            }
            delimited("_", &[b'_', b'\n'], "_")
                .filter(|&(_, b)| !s[b + 1..].chars().next().is_some_and(word))
                .map(|(a, b)| (Inline::Italic(&s[a..b]), b + 1))
        }
        _ => None,
    }
}

impl Parser<'_, '_> {
    fn obsidian_link(&mut self, raw: &str, alias: Option<&str>) -> DocNode {
        let hash = raw.find('#');
        let target = js_trim(hash.map_or(raw, |at| &raw[..at]));
        let label = alias.map(js_trim).filter(|label| !label.is_empty());
        if target.is_empty() {
            // `[[#Damping]]` points inside the note it is written in; there is
            // no such link in NotaBene, and a link to "" would be worse.
            let fallback = || {
                let after = hash.map_or(raw, |at| &raw[at + 1..]);
                js_trim(after.strip_prefix('^').unwrap_or(after)).to_owned()
            };
            return text_node(&label.map_or_else(fallback, str::to_owned), Vec::new());
        }
        let resolved = match self.resolve.as_mut() {
            Some(resolve) => resolve(target),
            None => ResolvedLink {
                title: wiki_basename(target),
                note_id: None,
            },
        };
        let mut map = Map::new();
        let differs = label.is_some_and(|label| label != resolved.title);
        map.insert("title".into(), Value::String(resolved.title));
        map.insert(
            "noteId".into(),
            resolved.note_id.map_or(Value::Null, Value::String),
        );
        if differs {
            map.insert("label".into(), Value::String(label.unwrap().to_owned()));
        }
        DocNode {
            attrs: Some(map),
            ..node("wikiLink")
        }
    }

    fn parse_inline(&mut self, source: &str, definitions: &Definitions) -> Vec<DocNode> {
        let mut nodes = Vec::new();
        let mut cursor = 0;
        let mut at = 0;
        let mut stops = Delimiters::new(source);
        while at < source.len() {
            let Some((token, end)) = inline_at(source, at, &mut stops) else {
                at += source[at..].chars().next().map_or(1, char::len_utf8);
                continue;
            };
            if at > cursor {
                nodes.push(text_node(&source[cursor..at], Vec::new()));
            }
            nodes.push(match token {
                Inline::Wiki(title, alias) => match self.dialect {
                    WikiDialect::Obsidian => self.obsidian_link(title, alias),
                    WikiDialect::NotaBene => DocNode {
                        attrs: attrs([
                            ("title", Value::String(title.to_owned())),
                            (
                                "noteId",
                                alias.map_or(Value::Null, |id| Value::String(id.to_owned())),
                            ),
                        ]),
                        ..node("wikiLink")
                    },
                },
                Inline::Task(id, label) => DocNode {
                    attrs: attrs([
                        ("taskId", Value::String(id.to_owned())),
                        ("label", Value::String(label.to_owned())),
                    ]),
                    ..node("taskRef")
                },
                Inline::Link(text, href) => text_node(
                    text,
                    vec![mark(
                        "link",
                        attrs([("href", Value::String(href.to_owned()))]),
                    )],
                ),
                Inline::Bold(text) => text_node(text, vec![mark("bold", None)]),
                Inline::Highlight(text) => text_node(
                    text,
                    vec![mark("highlight", attrs([("color", Value::Null)]))],
                ),
                Inline::Code(text) => text_node(text, vec![mark("code", None)]),
                Inline::Math(latex) => DocNode {
                    attrs: attrs([("latex", Value::String(latex.to_owned()))]),
                    ..node("math")
                },
                Inline::Italic(text) => text_node(text, vec![mark("italic", None)]),
                Inline::Footnote(label) => match definitions.get(label) {
                    Some(definition) => DocNode {
                        attrs: attrs([
                            ("id", Value::String(label.to_owned())),
                            (
                                "kind",
                                Value::String(
                                    if definition.endnote {
                                        "endnote"
                                    } else {
                                        "footnote"
                                    }
                                    .into(),
                                ),
                            ),
                            ("note", Value::String(definition.note.clone())),
                        ]),
                        ..node("footnote")
                    },
                    None => text_node(&source[at..end], Vec::new()),
                },
            });
            cursor = end;
            at = end;
        }
        if cursor < source.len() {
            nodes.push(text_node(&source[cursor..], Vec::new()));
        }
        nodes
    }

    fn paragraph(&mut self, text: &str, definitions: &Definitions) -> DocNode {
        let content = self.parse_inline(text, definitions);
        DocNode {
            content: (!content.is_empty()).then_some(content),
            ..node("paragraph")
        }
    }

    fn quoted_block(
        &mut self,
        lines: &[&str],
        start: usize,
        definitions: &Definitions,
    ) -> (DocNode, usize) {
        let first = lines[start];
        let toggle = toggle_marker(first);
        let marker = if toggle.is_some() {
            None
        } else {
            callout_marker(first)
        };
        let mut body = Vec::new();
        let mut index = start + 1;
        while index < lines.len() && lines[index].starts_with('>') {
            body.push(unquote(lines[index]));
            index += 1;
        }

        let folded = marker.is_some_and(|(_, fold, _)| !fold.is_empty());
        if toggle.is_some() || folded {
            let nested = self.parse(&body.join("\n"), definitions).content;
            let kind = marker.map_or("", |(kind, _, _)| kind);
            let summary = match toggle.flatten() {
                Some(label) => label.to_owned(),
                None => {
                    let inline = marker.map(|(_, _, text)| js_trim(text)).unwrap_or("");
                    if inline.is_empty() {
                        let mut chars = kind.chars();
                        chars.next().map_or(String::new(), |c| {
                            c.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase()
                        })
                    } else {
                        inline.to_owned()
                    }
                }
            };
            let summary = if summary.is_empty() {
                "Details".to_owned()
            } else {
                summary
            };
            let content = if nested.is_empty() {
                vec![self.paragraph("", definitions)]
            } else {
                nested
            };
            return (
                DocNode {
                    attrs: attrs([
                        ("summary", Value::String(summary)),
                        ("open", Value::Bool(false)),
                    ]),
                    content: Some(content),
                    ..node("toggle")
                },
                index,
            );
        }
        if let Some((kind, _, text)) = marker {
            // Text after the marker is a title when the callout goes on below
            // it, and the callout's whole content when it does not.
            let inline = js_trim(text);
            let bold;
            let mut source: Vec<&str> = Vec::new();
            if !inline.is_empty() {
                if body.iter().any(|line| !js_trim(line).is_empty()) {
                    bold = format!("**{inline}**");
                    source.push(&bold);
                    source.push("");
                } else {
                    source.push(inline);
                }
            }
            source.extend(body.iter().copied());
            let nested = self.parse(&source.join("\n"), definitions).content;
            let content = if nested.is_empty() {
                vec![self.paragraph("", definitions)]
            } else {
                nested
            };
            return (
                DocNode {
                    attrs: attrs([("kind", Value::String(callout_kind(kind).to_owned()))]),
                    content: Some(content),
                    ..node("callout")
                },
                index,
            );
        }
        let mut source = vec![unquote(first)];
        source.extend(body.iter().copied());
        let content = self.parse(&source.join("\n"), definitions).content;
        (
            DocNode {
                content: Some(content),
                ..node("blockquote")
            },
            index,
        )
    }

    fn parse(&mut self, markdown: &str, inherited: &Definitions) -> NoteDoc {
        let mut definitions = inherited.clone();
        let normalized = markdown.replace("\r\n", "\n").replace('\r', "\n");
        let lines: Vec<&str> = normalized
            .split('\n')
            .filter(|line| match definition(line) {
                Some((label, note)) => {
                    definitions.insert(
                        label.to_owned(),
                        Definition {
                            note: note.to_owned(),
                            endnote: label.starts_with("en-"),
                        },
                    );
                    false
                }
                None => true,
            })
            .collect();
        let mut content = Vec::new();
        let mut index = 0;

        while index < lines.len() {
            let line = lines[index];
            if js_trim(line).is_empty() {
                index += 1;
                continue;
            }

            if let Some(info) = fence_open(line) {
                let mut body = Vec::new();
                index += 1;
                while index < lines.len() && !fence_close(lines[index]) {
                    body.push(lines[index]);
                    index += 1;
                }
                index += 1;
                let joined = body.join("\n");
                let language = if info.is_empty() {
                    Value::Null
                } else {
                    Value::String(info.to_owned())
                };
                if info == "notabene-drawing" || info == "notabene-mindmap" {
                    let kind = if info == "notabene-drawing" {
                        "drawing"
                    } else {
                        "mindMap"
                    };
                    if let Ok(Value::Object(payload)) = parse_json(&joined) {
                        content.push(DocNode {
                            attrs: Some(payload),
                            ..node(kind)
                        });
                    } else {
                        content.push(DocNode {
                            attrs: attrs([("language", language)]),
                            content: Some(vec![text_node(&joined, Vec::new())]),
                            ..node("codeBlock")
                        });
                    }
                } else {
                    content.push(DocNode {
                        attrs: attrs([("language", language)]),
                        content: (!body.is_empty()).then(|| vec![text_node(&joined, Vec::new())]),
                        ..node("codeBlock")
                    });
                }
                continue;
            }

            if math_fence(line) {
                let mut latex = Vec::new();
                index += 1;
                while index < lines.len() && !math_fence(lines[index]) {
                    latex.push(lines[index]);
                    index += 1;
                }
                index += 1;
                content.push(DocNode {
                    attrs: attrs([("latex", Value::String(latex.join("\n")))]),
                    ..node("mathBlock")
                });
                continue;
            }

            if let Some((alt, asset)) = asset_image(line) {
                content.push(DocNode {
                    attrs: attrs([
                        ("assetId", Value::String(asset.to_owned())),
                        ("alt", Value::String(alt.to_owned())),
                        ("caption", Value::String(alt.to_owned())),
                        ("align", Value::String("center".into())),
                        ("width", Value::from(640)),
                    ]),
                    ..node("image")
                });
                index += 1;
                continue;
            }

            if let Some((level, rest)) = heading_prefix(line) {
                if let Some(text) = ws_then_rest(rest) {
                    let inline = self.parse_inline(text, &definitions);
                    content.push(DocNode {
                        attrs: attrs([("level", Value::from(level))]),
                        content: Some(inline),
                        ..node("heading")
                    });
                    index += 1;
                    continue;
                }
            }

            if horizontal_rule(line) {
                content.push(node("horizontalRule"));
                index += 1;
                continue;
            }

            if line.starts_with('>') {
                let (quoted, next) = self.quoted_block(&lines, index, &definitions);
                content.push(quoted);
                index = next;
                continue;
            }

            if task(line).is_some() {
                let mut items = Vec::new();
                while let Some((checked, text)) = lines.get(index).and_then(|l| task(l)) {
                    let item = self.paragraph(text, &definitions);
                    items.push(DocNode {
                        attrs: attrs([("checked", Value::Bool(checked))]),
                        content: Some(vec![item]),
                        ..node("taskItem")
                    });
                    index += 1;
                }
                content.push(DocNode {
                    content: Some(items),
                    ..node("taskList")
                });
                continue;
            }

            let numbered = ordered(line);
            if bullet(line, b"-*+").is_some() || numbered.is_some() {
                let mut items = Vec::new();
                loop {
                    let Some(candidate) = lines.get(index) else {
                        break;
                    };
                    let text = if numbered.is_some() {
                        ordered(candidate).map(|(_, text)| text)
                    } else {
                        bullet(candidate, b"-*+")
                    };
                    let Some(text) = text else { break };
                    let item = self.paragraph(text, &definitions);
                    items.push(DocNode {
                        content: Some(vec![item]),
                        ..node("listItem")
                    });
                    index += 1;
                }
                content.push(match numbered {
                    Some((digits, _)) => DocNode {
                        attrs: attrs([(
                            "start",
                            number_value(digits.parse::<f64>().unwrap_or(f64::NAN)),
                        )]),
                        content: Some(items),
                        ..node("orderedList")
                    },
                    None => DocNode {
                        content: Some(items),
                        ..node("bulletList")
                    },
                });
                continue;
            }

            if line.contains('|')
                && lines
                    .get(index + 1)
                    .is_some_and(|next| is_table_divider(next))
            {
                let mut rows = Vec::new();
                let header = cells(line);
                let row = |values: Vec<String>, kind: &str, parser: &mut Self| DocNode {
                    content: Some(
                        values
                            .iter()
                            .map(|value| DocNode {
                                content: Some(vec![parser.paragraph(value, &definitions)]),
                                ..node(kind)
                            })
                            .collect(),
                    ),
                    ..node("tableRow")
                };
                rows.push(row(header, "tableHeader", self));
                index += 2;
                while index < lines.len() && lines[index].contains('|') {
                    rows.push(row(cells(lines[index]), "tableCell", self));
                    index += 1;
                }
                content.push(DocNode {
                    content: Some(rows),
                    ..node("table")
                });
                continue;
            }

            let mut paragraph_lines = vec![line];
            index += 1;
            while index < lines.len()
                && !js_trim(lines[index]).is_empty()
                && !breaks_paragraph(lines[index])
            {
                paragraph_lines.push(lines[index]);
                index += 1;
            }
            let paragraph = self.paragraph(&paragraph_lines.join(" "), &definitions);
            content.push(paragraph);
        }

        NoteDoc {
            attrs: None,
            content,
        }
    }
}

/// Parse NotaBene's Markdown dialect (or Obsidian's) into a document.
pub fn markdown_to_doc(
    markdown: &str,
    dialect: WikiDialect,
    resolve: Option<&mut Resolver<'_>>,
) -> NoteDoc {
    let mut parser = Parser { dialect, resolve };
    parser.parse(markdown, &HashMap::new())
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

type Labels = HashMap<*const DocNode, String>;

fn attr<'n>(node: &'n DocNode, name: &str) -> Option<&'n Value> {
    node.attrs.as_ref()?.get(name)
}

fn inline_to_markdown(node: &DocNode, labels: &Labels) -> String {
    match node.kind.as_str() {
        "wikiLink" => {
            let title = string_or(attr(node, "title"), "");
            match attr(node, "noteId") {
                id if truthy(id) => format!("[[{title}|{}]]", string_or(id, "")),
                _ => format!("[[{title}]]"),
            }
        }
        // Round-trips, so a chip exported and imported again stays a chip.
        "taskRef" => {
            let label = string_or(attr(node, "label"), "");
            match attr(node, "taskId") {
                id if truthy(id) => format!("[task:{}|{label}]", string_or(id, "")),
                _ => format!("☐ {label}"),
            }
        }
        "footnote" => format!(
            "[^{}]",
            labels
                .get(&(node as *const DocNode))
                .map_or("fn-1", String::as_str)
        ),
        "math" => format!("${}$", string_or(attr(node, "latex"), "")),
        "image" => {
            let caption = match attr(node, "caption") {
                None | Some(Value::Null) => string_or(attr(node, "alt"), ""),
                some => string_or(some, ""),
            };
            format!(
                "![{caption}](asset:{})",
                string_or(attr(node, "assetId"), "")
            )
        }
        "text" => {
            let mut text = node.text.clone().unwrap_or_default();
            for mark in node.marks.as_deref().unwrap_or(&[]) {
                text = match mark.kind.as_str() {
                    "bold" => format!("**{text}**"),
                    "italic" => format!("*{text}*"),
                    "strike" => format!("~~{text}~~"),
                    "code" => format!("`{text}`"),
                    "highlight" => format!("=={text}=="),
                    "link" => format!(
                        "[{text}]({})",
                        string_or(mark.attrs.as_ref().and_then(|a| a.get("href")), "")
                    ),
                    _ => text,
                };
            }
            text
        }
        _ => node
            .children()
            .iter()
            .map(|child| inline_to_markdown(child, labels))
            .collect(),
    }
}

fn quote_lines(text: &str) -> String {
    text.split('\n')
        .map(|line| format!("> {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn block_to_markdown(node: &DocNode, labels: &Labels) -> String {
    let inline = || -> String {
        node.children()
            .iter()
            .map(|c| inline_to_markdown(c, labels))
            .collect()
    };
    let nested = || -> String {
        node.children()
            .iter()
            .map(|c| block_to_markdown(c, labels))
            .collect::<Vec<_>>()
            .join("\n\n")
    };
    let item_text = |item: &DocNode| -> String {
        item.children()
            .iter()
            .map(|c| block_to_markdown(c, labels))
            .collect::<Vec<_>>()
            .join(" ")
    };
    match node.kind.as_str() {
        "paragraph" => inline(),
        "heading" => {
            let level = to_number(attr(node, "level").unwrap_or(&Value::Null));
            let level = if attr(node, "level").is_none_or(Value::is_null) {
                1.0
            } else {
                level
            };
            let hashes = if level.is_finite() && level > 0.0 {
                level.trunc().min(6.0) as usize
            } else {
                0
            };
            format!("{} {}", "#".repeat(hashes), inline())
        }
        "horizontalRule" => "---".to_owned(),
        "blockquote" => quote_lines(&nested()),
        "callout" => {
            let kind = string_or(attr(node, "kind"), "info").to_uppercase();
            format!("> [!{kind}]\n{}", quote_lines(&nested()))
        }
        "toggle" => format!(
            "> [!TOGGLE {}]\n{}",
            string_or(attr(node, "summary"), "Details"),
            quote_lines(&nested())
        ),
        "codeBlock" => {
            let body: String = node
                .children()
                .iter()
                .map(|c| c.text.as_deref().unwrap_or(""))
                .collect();
            format!("```{}\n{body}\n```", string_or(attr(node, "language"), ""))
        }
        "mathBlock" => format!("$$\n{}\n$$", string_or(attr(node, "latex"), "")),
        "bulletList" => node
            .children()
            .iter()
            .map(|item| format!("- {}", item_text(item)))
            .collect::<Vec<_>>()
            .join("\n"),
        "orderedList" => {
            let start = match attr(node, "start") {
                None | Some(Value::Null) => 1.0,
                Some(value) => to_number(value),
            };
            node.children()
                .iter()
                .enumerate()
                .map(|(index, item)| {
                    format!(
                        "{}. {}",
                        crate::js::number_to_string(start + index as f64),
                        item_text(item)
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        }
        "taskList" => node
            .children()
            .iter()
            .map(|item| {
                let checked = if truthy(attr(item, "checked")) {
                    'x'
                } else {
                    ' '
                };
                format!("- [{checked}] {}", item_text(item))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        "table" => {
            let values: Vec<Vec<String>> = node
                .children()
                .iter()
                .map(|row| {
                    row.children()
                        .iter()
                        .map(|cell| item_text(cell).replace('|', "\\|"))
                        .collect()
                })
                .collect();
            let Some(header) = values.first() else {
                return String::new();
            };
            let mut lines = vec![
                format!("| {} |", header.join(" | ")),
                format!("| {} |", vec!["---"; header.len()].join(" | ")),
            ];
            lines.extend(
                values[1..]
                    .iter()
                    .map(|row| format!("| {} |", row.join(" | "))),
            );
            lines.join("\n")
        }
        "drawing" | "mindMap" => {
            let fence = if node.kind == "drawing" {
                "notabene-drawing"
            } else {
                "notabene-mindmap"
            };
            let json = node
                .attrs
                .as_ref()
                .map_or_else(|| "{}".to_owned(), stringify_object);
            format!("```{fence}\n{json}\n```")
        }
        "image" | "wikiLink" | "taskRef" | "math" | "footnote" => inline_to_markdown(node, labels),
        _ => nested(),
    }
}

/// Write a document as NotaBene's Markdown: what exports produce, and what
/// `markdown_to_doc` reads back.
pub fn doc_to_markdown(doc: &NoteDoc) -> String {
    fn walk<'n>(node: &'n DocNode, notes: &mut Vec<&'n DocNode>) {
        if node.kind == "footnote" {
            notes.push(node);
        }
        for child in node.children() {
            walk(child, notes);
        }
    }
    let mut notes = Vec::new();
    for node in &doc.content {
        walk(node, &mut notes);
    }
    let mut labels: Labels = HashMap::new();
    let (mut footnotes, mut endnotes) = (0, 0);
    for note in &notes {
        let endnote = attr(note, "kind").and_then(Value::as_str) == Some("endnote");
        let label = if endnote {
            endnotes += 1;
            format!("en-{endnotes}")
        } else {
            footnotes += 1;
            format!("fn-{footnotes}")
        };
        labels.insert(*note as *const DocNode, label);
    }
    let blocks: Vec<String> = doc
        .content
        .iter()
        .map(|node| block_to_markdown(node, &labels))
        .filter(|block| !block.is_empty())
        .collect();
    let joined = blocks.join("\n\n");
    let body = js_trim(&joined);
    let definitions: Vec<String> = notes
        .iter()
        .map(|note| {
            format!(
                "[^{}]: {}",
                labels[&(*note as *const DocNode)],
                string_or(attr(note, "note"), "").replace('\n', " ")
            )
        })
        .collect();
    let definitions = definitions.join("\n");
    [body, definitions.as_str()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(markdown: &str) -> serde_json::Value {
        serde_json::to_value(markdown_to_doc(markdown, WikiDialect::NotaBene, None)).unwrap()
    }

    #[test]
    fn footnotes_round_trip() {
        let markdown =
            "Claim[^fn-1] and coda[^en-1].\n\n[^fn-1]: Source note\n[^en-1]: Closing note";
        let doc = markdown_to_doc(markdown, WikiDialect::NotaBene, None);
        assert_eq!(doc_to_markdown(&doc), markdown);
    }

    #[test]
    fn the_inline_vocabulary_round_trips() {
        let markdown = "A **bold** and *slanted* idea with `code`, ==marked==, $x^2$, \
            [a link](https://example.com), [[Limits|note_limits]] and [task:task_1|Problem set 3].";
        let doc = markdown_to_doc(markdown, WikiDialect::NotaBene, None);
        assert_eq!(doc_to_markdown(&doc), markdown);
    }

    #[test]
    fn underscores_inside_a_word_stay() {
        for text in ["my_var_name and run_it", "été_là_é", "a_b_"] {
            assert_eq!(parse(text)["content"][0]["content"][0]["text"], text);
        }
        let doc = markdown_to_doc("_really_ (_so_)", WikiDialect::NotaBene, None);
        assert_eq!(doc_to_markdown(&doc), "*really* (*so*)");
    }

    #[test]
    fn headings_take_a_space_back_when_nothing_else_is_left() {
        assert_eq!(parse("#  ")["content"][0]["content"][0]["text"], " ");
        assert_eq!(parse("# ")["content"][0]["type"], "paragraph");
        assert_eq!(parse("####### x")["content"][0]["type"], "paragraph");
    }

    #[test]
    fn obsidian_links_resolve_through_the_callback() {
        let mut resolve = |target: &str| ResolvedLink {
            title: format!("T:{target}"),
            note_id: Some("id1".into()),
        };
        let doc = markdown_to_doc(
            "[[Physics/Week 4#Heading|damping]] [[#Local]]",
            WikiDialect::Obsidian,
            Some(&mut resolve),
        );
        let value = serde_json::to_value(&doc).unwrap();
        assert_eq!(
            value["content"][0]["content"][0]["attrs"],
            serde_json::json!({ "title": "T:Physics/Week 4", "noteId": "id1", "label": "damping" })
        );
        assert_eq!(value["content"][0]["content"][2]["text"], "Local");
    }

    #[test]
    fn tables_split_on_unescaped_pipes() {
        let doc = parse("| a \\| b | c |\n| --- | --- |\n| 1 | 2 |");
        assert_eq!(
            doc["content"][0]["content"][0]["content"][0]["content"][0]["content"][0]["text"],
            "a | b"
        );
        assert!(is_table_divider("|---|"));
        assert!(is_table_divider("--- | :---:"));
        assert!(!is_table_divider("---"));
        assert!(!is_table_divider("|---"));
    }
}
