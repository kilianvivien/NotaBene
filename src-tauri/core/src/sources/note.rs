//! One Markdown file from another app, turned into a source note
//! (`convertMarkdownNote` in `src/lib/import/sources/markdownNote.ts` before
//! 1.8).
//!
//! Shared by every reader whose notes are Markdown files — a plain folder, an
//! Obsidian vault, a Notion export — because the part they share is the part
//! that is easy to get subtly wrong: leaving code blocks alone, putting an
//! image on a line of its own so the parser sees it, keeping a link to
//! another note a link.
//!
//! Nothing here decides what a link points at. The reader passes resolvers
//! that know its own conventions, and the planner decides which note a
//! `[[target]]` means once it has seen the whole batch.
//!
//! Two things are left to the caller on purpose. Dates are returned as the
//! frontmatter wrote them (`created_candidates`), because which strings are a
//! date, and in which time zone, is JavaScript's `Date.parse` and the Mac's
//! zone — the webview decides. And a URL's host comes from the caller's
//! parser (`host`), the browser's `new URL()` in the webview.

use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

use super::frontmatter::{frontmatter_list, frontmatter_string, parse_frontmatter, tag_separator};
use super::paths::{basename, extension_of, is_image_path, is_markdown_path, strip_extension};
use super::{warn, Warning};
use crate::js::is_line_terminator;
use crate::markdown::callout_kind;
use crate::unicode::{byte_offset, is_js_whitespace, is_letter, is_mention_word, js_trim};

pub const TAG_NAMESPACES: [&str; 7] = [
    "topic", "prof", "semester", "exam", "type", "author", "source",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flavour {
    Markdown,
    Obsidian,
    Notion,
}

impl Flavour {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "markdown" => Some(Self::Markdown),
            "obsidian" => Some(Self::Obsidian),
            "notion" => Some(Self::Notion),
            _ => None,
        }
    }
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceTag {
    pub namespace: Option<String>,
    pub name: String,
}

/// A picture the note uses: `key` is what `asset:` names in its Markdown,
/// `reference` what the reader's resolver returned for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NoteAttachment {
    pub key: String,
    pub reference: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertedNote {
    pub title: String,
    pub markdown: String,
    pub tags: Vec<SourceTag>,
    pub aliases: Vec<String>,
    /// Frontmatter values that may be a creation date, most preferred first.
    pub created_candidates: Vec<String>,
    pub updated_candidates: Vec<String>,
    pub attachments: Vec<NoteAttachment>,
    pub warnings: Vec<Warning>,
}

pub struct ConvertInput<'a> {
    pub text: &'a str,
    pub flavour: Flavour,
    /// The reader's idea of the title, used when frontmatter has none.
    pub title: &'a str,
}

/// What the reader knows about its own files.
pub trait Resolvers {
    /// An image reference, decoded and without its fragment, to the
    /// reader's reference for that picture.
    fn attachment(&mut self, href: &str) -> Option<String>;
    /// A Markdown link's target to the `[[target]]` the planner should
    /// resolve: a source path for a folder, a title for Notion.
    fn note_link(&mut self, href: &str) -> Option<String>;
    /// `new URL(value).hostname`, or `None` when it does not parse.
    fn host(&mut self, url: &str) -> Option<String>;
}

const DATE_KEYS_CREATED: [&str; 5] = [
    "created",
    "date",
    "created_at",
    "creation date",
    "date created",
];
const DATE_KEYS_UPDATED: [&str; 5] = [
    "updated",
    "modified",
    "updated_at",
    "last modified",
    "date modified",
];

/// `value.slice(0, units)` in UTF-16 units, kept on a character boundary.
fn slice_units(value: &str, units: usize) -> &str {
    &value[..byte_offset(value, units).unwrap_or(value.len())]
}

fn tag_from_text(raw: &str) -> Option<SourceTag> {
    let trimmed = js_trim(raw);
    let text = js_trim(trimmed.strip_prefix('#').unwrap_or(trimmed));
    if text.is_empty() {
        return None;
    }
    if let Some(separator) = text.find(':').filter(|&index| index > 0) {
        let namespace = text[..separator].to_lowercase();
        if TAG_NAMESPACES.contains(&namespace.as_str()) {
            let name = slice_units(js_trim(&text[separator + 1..]), 100);
            return (!name.is_empty()).then(|| SourceTag {
                namespace: Some(namespace),
                name: name.to_owned(),
            });
        }
    }
    Some(SourceTag {
        namespace: None,
        name: slice_units(text, 100).to_owned(),
    })
}

fn starts_with_ignore_ascii_case(value: &str, prefix: &str) -> bool {
    value
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

/// `https://arxiv.org/abs/…` is a source worth faceting by; the whole URL as
/// a tag name is not.
fn source_tag(value: &str, resolvers: &mut dyn Resolvers) -> Option<SourceTag> {
    let text = js_trim(value);
    if text.is_empty() {
        return None;
    }
    if starts_with_ignore_ascii_case(text, "http://")
        || starts_with_ignore_ascii_case(text, "https://")
    {
        let host = resolvers.host(text)?;
        let name = host.strip_prefix("www.").unwrap_or(&host);
        return Some(SourceTag {
            namespace: Some("source".into()),
            name: name.to_owned(),
        });
    }
    Some(SourceTag {
        namespace: Some("source".into()),
        name: slice_units(text, 100).to_owned(),
    })
}

/// `localeCompare(…, { sensitivity: 'accent' }) === 0`: case aside, the same
/// text — compared in one normal form, as the collator does.
fn same_name(a: &str, b: &str) -> bool {
    a.nfc()
        .flat_map(char::to_lowercase)
        .eq(b.nfc().flat_map(char::to_lowercase))
}

fn add_tag(tags: &mut Vec<SourceTag>, tag: Option<SourceTag>) {
    let Some(tag) = tag else { return };
    if !tags
        .iter()
        .any(|entry| entry.namespace == tag.namespace && same_name(&entry.name, &tag.name))
    {
        tags.push(tag);
    }
}

/// `/^\s*(```|~~~)/` → the fence.
fn fence_of(line: &str) -> Option<&'static str> {
    let rest = line.trim_start_matches(is_js_whitespace);
    if rest.starts_with("```") {
        Some("```")
    } else if rest.starts_with("~~~") {
        Some("~~~")
    } else {
        None
    }
}

/// `/^\s*\$\$\s*$/`.
fn is_math_fence(line: &str) -> bool {
    js_trim(line) == "$$"
}

/// Obsidian's `%%comment%%` blocks, removed: `/%%[\s\S]*?%%/g`.
fn strip_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("%%") {
        match rest[open + 2..].find("%%") {
            Some(close) => {
                out.push_str(&rest[..open]);
                rest = &rest[open + 2 + close + 2..];
            }
            None => break,
        }
    }
    out.push_str(rest);
    out
}

/// Obsidian's block id at the end of a line: `/\s\^[A-Za-z0-9-]+\s*$/`.
fn strip_block_id(line: &str) -> &str {
    let body = line.trim_end_matches(is_js_whitespace);
    let id_start = body
        .trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '-')
        .len();
    if id_start == body.len() {
        return line;
    }
    let Some(before_caret) = body[..id_start].strip_suffix('^') else {
        return line;
    };
    match before_caret.chars().next_back() {
        Some(space) if is_js_whitespace(space) => &line[..before_caret.len() - space.len_utf8()],
        _ => line,
    }
}

/// `/^(\s*>\s*)\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/` → `(prefix, kind, fold, title)`.
fn callout_line(line: &str) -> Option<(&str, &str, &str, &str)> {
    let lead = line.len() - line.trim_start_matches(is_js_whitespace).len();
    let after_quote = line[lead..].strip_prefix('>')?;
    let gap = after_quote.len() - after_quote.trim_start_matches(is_js_whitespace).len();
    let prefix_end = lead + 1 + gap;
    let rest = line[prefix_end..].strip_prefix("[!")?;
    let kind_end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
        .unwrap_or(rest.len());
    if kind_end == 0 {
        return None;
    }
    let after_kind = rest[kind_end..].strip_prefix(']')?;
    let fold_end = usize::from(after_kind.starts_with(['+', '-']));
    let title = after_kind[fold_end..].trim_start_matches([' ', '\t']);
    if title.chars().any(is_line_terminator) {
        return None;
    }
    Some((
        &line[..prefix_end],
        &rest[..kind_end],
        &after_kind[..fold_end],
        title,
    ))
}

/// `decodeURIComponent` that never throws: a stray `%` in a file name is data.
pub fn safe_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    if !bytes.contains(&b'%') {
        return value.to_owned();
    }
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = bytes
                .get(index + 1..index + 3)
                .and_then(|pair| std::str::from_utf8(pair).ok())
                .and_then(|pair| u8::from_str_radix(pair, 16).ok());
            match hex {
                Some(byte)
                    if bytes[index + 1].is_ascii_hexdigit()
                        && bytes[index + 2].is_ascii_hexdigit() =>
                {
                    out.push(byte);
                    index += 3;
                }
                _ => return value.to_owned(),
            }
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| value.to_owned())
}

/// `/^[a-z][a-z0-9+.-]*:/i`.
fn has_scheme(href: &str) -> bool {
    let mut chars = href.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    for character in chars {
        if character == ':' {
            return true;
        }
        if !(character.is_ascii_alphanumeric() || matches!(character, '+' | '.' | '-')) {
            return false;
        }
    }
    false
}

/// `rawHref.replace(/^<|>$/g, '')`.
fn unwrap_href(raw: &str) -> &str {
    let raw = raw.strip_prefix('<').unwrap_or(raw);
    raw.strip_suffix('>').unwrap_or(raw)
}

/// `(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\)` from `at`: the raw href and the end
/// of the match.
fn link_target(text: &str, at: usize) -> Option<(&str, usize)> {
    let rest = &text[at..];
    let close = |from: usize| -> Option<usize> {
        let tail = &text[from..];
        if tail.starts_with(')') {
            return Some(from + 1);
        }
        let spaced = tail.trim_start_matches(is_js_whitespace);
        if spaced.len() == tail.len() {
            return None;
        }
        let quoted = spaced.strip_prefix('"')?;
        let end = quoted.find('"')?;
        let after = &quoted[end + 1..];
        after.starts_with(')').then(|| text.len() - after.len() + 1)
    };
    if rest.starts_with('<') {
        if let Some(end) = rest[1..].find('>').filter(|&end| end > 0) {
            let href_end = at + 1 + end + 1;
            if let Some(match_end) = close(href_end) {
                return Some((&text[at..href_end], match_end));
            }
        }
    }
    let len = rest
        .find(|c: char| c == ')' || is_js_whitespace(c))
        .unwrap_or(rest.len());
    if len == 0 {
        return None;
    }
    close(at + len).map(|end| (&text[at..at + len], end))
}

/// `\[([^\]]*)\]\(` from `at` (just past the `[`): the label and the index
/// after `(`. `non_empty` is `+` rather than `*`.
fn bracket_label(text: &str, at: usize, non_empty: bool) -> Option<(&str, usize)> {
    let end = text[at..].find(']')?;
    if non_empty && end == 0 {
        return None;
    }
    let after = at + end + 1;
    text[after..]
        .starts_with('(')
        .then(|| (&text[at..at + end], after + 1))
}

/// `/^\d+(x\d+)?$/`: an Obsidian size, not an alt text.
fn is_size(value: &str) -> bool {
    let (width, height) = match value.split_once('x') {
        Some((width, height)) => (width, Some(height)),
        None => (value, None),
    };
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    digits(width) && height.map_or(true, digits)
}

/// `alt.replace(/\|\d+(x\d+)?$/, '')`.
fn strip_size_suffix(alt: &str) -> &str {
    match alt.rfind('|') {
        Some(bar) if is_size(&alt[bar + 1..]) => &alt[..bar],
        _ => alt,
    }
}

const NUL: char = '\0';

struct Converter<'r> {
    flavour: Flavour,
    resolvers: &'r mut dyn Resolvers,
    warnings: Vec<Warning>,
    tags: Vec<SourceTag>,
    attachments: Vec<NoteAttachment>,
    images: Vec<(String, String)>,
}

impl Converter<'_> {
    fn add_image(&mut self, alt: &str, reference: String) -> String {
        let key = format!("nb-source-{}", self.images.len());
        self.attachments.push(NoteAttachment {
            key: key.clone(),
            reference,
        });
        let alt: String = alt
            .chars()
            .map(|c| {
                if matches!(c, '[' | ']' | '\n') {
                    ' '
                } else {
                    c
                }
            })
            .collect();
        self.images.push((js_trim(&alt).to_owned(), key));
        format!("{NUL}{}{NUL}", self.images.len() - 1)
    }

    /// `![[figure.png|300]]`, `![[Other note]]` — Obsidian's embed.
    fn embeds(&mut self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(open) = rest.find("![[") {
            let body = &rest[open + 3..];
            let target_len = body.find([']', '|']).unwrap_or(body.len());
            let parsed = (target_len > 0)
                .then(|| {
                    let after = &body[target_len..];
                    if let Some(alt_body) = after.strip_prefix('|') {
                        let alt_len = alt_body.find(']')?;
                        alt_body[alt_len..]
                            .starts_with("]]")
                            .then(|| (Some(&alt_body[..alt_len]), target_len + 1 + alt_len + 2))
                    } else {
                        after.starts_with("]]").then_some((None, target_len + 2))
                    }
                })
                .flatten();
            let Some((raw_alt, consumed)) = parsed else {
                // `![[` that is not an embed: step past its `!` only.
                out.push_str(&rest[..open + 1]);
                rest = &rest[open + 1..];
                continue;
            };
            out.push_str(&rest[..open]);
            let raw_target = &body[..target_len];
            out.push_str(&self.embed(raw_target, raw_alt));
            rest = &body[consumed..];
        }
        out.push_str(rest);
        out
    }

    fn embed(&mut self, raw_target: &str, raw_alt: Option<&str>) -> String {
        let target = js_trim(raw_target.split('#').next().unwrap_or(""));
        let alt = raw_alt
            .filter(|alt| !alt.is_empty() && !is_size(js_trim(alt)))
            .map(js_trim)
            .unwrap_or("");
        if is_image_path(target) {
            if let Some(reference) = self.resolvers.attachment(target) {
                return self.add_image(alt, reference);
            }
            warn(&mut self.warnings, "attachmentMissing", 1);
            return basename(target).to_owned();
        }
        if extension_of(target).is_empty() || is_markdown_path(target) {
            // Transclusion was declined: the embed becomes the link it is
            // underneath, and the preview says so rather than inlining.
            warn(&mut self.warnings, "embedAsLink", 1);
            return format!("[[{}]]", js_trim(raw_target));
        }
        warn(&mut self.warnings, "fileLinkDropped", 1);
        basename(target).to_owned()
    }

    /// `![alt](path "title")`.
    fn images(&mut self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut cursor = 0;
        let mut search = 0;
        while let Some(found) = text[search..].find("![") {
            let start = search + found;
            let Some((raw_alt, href_at)) = bracket_label(text, start + 2, false) else {
                search = start + 1;
                continue;
            };
            let Some((raw_href, end)) = link_target(text, href_at) else {
                search = start + 1;
                continue;
            };
            out.push_str(&text[cursor..start]);
            out.push_str(&self.image(raw_alt, raw_href));
            cursor = end;
            search = end;
        }
        out.push_str(&text[cursor..]);
        out
    }

    fn image(&mut self, raw_alt: &str, raw_href: &str) -> String {
        let href = unwrap_href(raw_href);
        let alt = js_trim(strip_size_suffix(raw_alt));
        if has_scheme(href) {
            if starts_with_ignore_ascii_case(href, "http:")
                || starts_with_ignore_ascii_case(href, "https:")
            {
                // The webview loads no remote images, by CSP and by
                // principle; a link keeps the picture one click away.
                warn(&mut self.warnings, "remoteImage", 1);
                let label = if alt.is_empty() { href } else { alt };
                return format!("[{label}]({href})");
            }
            warn(&mut self.warnings, "attachmentMissing", 1);
            return alt.to_owned();
        }
        let path = safe_decode(href.split('#').next().unwrap_or(""));
        if let Some(reference) = self.resolvers.attachment(&path) {
            return self.add_image(alt, reference);
        }
        warn(&mut self.warnings, "attachmentMissing", 1);
        alt.to_owned()
    }

    /// `[text](Other%20note.md)` — a link to another note, written as a path:
    /// `/(^|[^!])\[([^\]]+)\]\(…\)/g`.
    fn links(&mut self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut cursor = 0;
        let mut position = 0;
        while position < text.len() {
            // `^` first, then one character that is not `!`.
            let mut attempts: Vec<(usize, usize)> = Vec::with_capacity(2);
            if position == 0 {
                attempts.push((0, 0));
            }
            let character = text[position..].chars().next().unwrap_or(NUL);
            if character != '!' {
                attempts.push((position, position + character.len_utf8()));
            }
            let mut matched = None;
            for (before_start, bracket) in attempts {
                if !text[bracket..].starts_with('[') {
                    continue;
                }
                let Some((label, href_at)) = bracket_label(text, bracket + 1, true) else {
                    continue;
                };
                let Some((raw_href, end)) = link_target(text, href_at) else {
                    continue;
                };
                matched = Some((before_start, bracket, label, raw_href, end));
                break;
            }
            match matched {
                Some((before_start, bracket, label, raw_href, end)) => {
                    out.push_str(&text[cursor..before_start]);
                    let before = &text[before_start..bracket];
                    match self.link(label, raw_href) {
                        Some(replacement) => {
                            out.push_str(before);
                            out.push_str(&replacement);
                        }
                        None => out.push_str(&text[before_start..end]),
                    }
                    cursor = end;
                    position = end;
                }
                None => position += character.len_utf8(),
            }
        }
        out.push_str(&text[cursor..]);
        out
    }

    /// The replacement for a link, without its `before`; `None` keeps it.
    fn link(&mut self, label: &str, raw_href: &str) -> Option<String> {
        let href = unwrap_href(raw_href);
        if has_scheme(href) {
            return None;
        }
        if href.starts_with('#') {
            return Some(label.to_owned());
        }
        let path = safe_decode(href.split('#').next().unwrap_or(""));
        let aliased = label.replace('|', "/");
        if let Some(target) = self.resolvers.note_link(&path) {
            let plain = strip_extension(basename(&target));
            let trimmed = js_trim(label);
            return Some(if trimmed == plain || trimmed == target {
                format!("[[{target}]]")
            } else {
                format!("[[{target}|{aliased}]]")
            });
        }
        if is_markdown_path(&path) {
            // A note that was not in the export: a link waiting for its note,
            // exactly as `[[Title]]` is.
            return Some(format!(
                "[[{}|{aliased}]]",
                strip_extension(basename(&path))
            ));
        }
        warn(&mut self.warnings, "fileLinkDropped", 1);
        Some(label.to_owned())
    }

    /// Obsidian's inline `#tags`:
    /// `/(?:^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu`.
    fn inline_tags(&mut self, text: &str) {
        let is_tag = |c: char| is_mention_word(c) || c == '/' || c == '-';
        let is_word = |c: char| is_letter(c) || matches!(c, '_' | '/' | '-');
        let mut previous: Option<char> = None;
        let mut index = 0;
        while index < text.len() {
            let character = text[index..].chars().next().unwrap_or(NUL);
            let starts = previous.map_or(true, is_js_whitespace);
            if character == '#' && starts {
                let body = &text[index + 1..];
                let len = body.find(|c: char| !is_tag(c)).unwrap_or(body.len());
                let tag = &body[..len];
                if tag.chars().any(is_word) {
                    add_tag(&mut self.tags, tag_from_text(tag));
                    index += 1 + len;
                    previous = tag.chars().next_back();
                    continue;
                }
            }
            previous = Some(character);
            index += character.len_utf8();
        }
    }

    fn rewrite_segment(&mut self, segment: &str) -> String {
        let out = self.embeds(segment);
        let out = self.images(&out);
        let out = self.links(&out);
        if self.flavour == Flavour::Obsidian {
            self.inline_tags(&out);
        }
        out
    }

    /// Rewrite one line outside code: inline code spans stay exactly as typed.
    fn rewrite_line(&mut self, line: &str) -> String {
        let mut out = String::with_capacity(line.len());
        let mut rest = line;
        while let Some(open) = rest.find('`') {
            let Some(close) = rest[open + 1..].find('`') else {
                break;
            };
            out.push_str(&self.rewrite_segment(&rest[..open]));
            out.push_str(&rest[open..open + 1 + close + 1]);
            rest = &rest[open + 1 + close + 1..];
        }
        out.push_str(&self.rewrite_segment(rest));
        out
    }
}

/// `/^(\s*>\s?)*/`: a blockquote's markers.
fn quote_prefix(line: &str) -> &str {
    let mut end = 0;
    loop {
        let rest = &line[end..];
        let skipped = rest.trim_start_matches(is_js_whitespace);
        let Some(after) = skipped.strip_prefix('>') else {
            return &line[..end];
        };
        let mut next = line.len() - after.len();
        if let Some(space) = after.chars().next().filter(|c| is_js_whitespace(*c)) {
            next += space.len_utf8();
        }
        end = next;
    }
}

/// `markdown.replace(/\n{3,}/g, '\n\n')`.
fn squeeze_blank_lines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut run = 0;
    for character in text.chars() {
        if character == '\n' {
            run += 1;
            if run <= 2 {
                out.push('\n');
            }
        } else {
            run = 0;
            out.push(character);
        }
    }
    out
}

/// `/^#\s+(.+?)\s*(?:\n|$)/` → the heading's text and the match's length.
fn first_heading(markdown: &str) -> Option<(&str, usize)> {
    let after = markdown.strip_prefix('#')?;
    let text = after.trim_start_matches(is_js_whitespace);
    if text.len() == after.len() || text.is_empty() {
        return None;
    }
    let start = markdown.len() - text.len();
    let line_end = text.find(is_line_terminator).unwrap_or(text.len());
    if line_end == 0 {
        return None;
    }
    let heading = text[..line_end].trim_end_matches(is_js_whitespace);
    let heading_end = start + heading.len();
    // `\s*` then a newline or the end: all the whitespace that follows, back
    // to its last newline unless it runs to the end.
    let tail = &markdown[heading_end..];
    let spaces = tail.len() - tail.trim_start_matches(is_js_whitespace).len();
    let end = if heading_end + spaces == markdown.len() {
        markdown.len()
    } else {
        heading_end + tail[..spaces].rfind('\n')? + 1
    };
    Some((heading, end))
}

pub fn convert_markdown_note(
    input: ConvertInput<'_>,
    resolvers: &mut dyn Resolvers,
) -> ConvertedNote {
    let obsidian = input.flavour == Flavour::Obsidian;
    let parsed = parse_frontmatter(input.text);
    let data = &parsed.data;
    let field = |name: &str| data.get(name);

    let mut converter = Converter {
        flavour: input.flavour,
        resolvers,
        warnings: Vec::new(),
        tags: Vec::new(),
        attachments: Vec::new(),
        images: Vec::new(),
    };
    warn(
        &mut converter.warnings,
        "frontmatterUnsupported",
        parsed.unsupported.len(),
    );

    for raw in frontmatter_list(field("tags"), tag_separator)
        .into_iter()
        .chain(frontmatter_list(field("tag"), tag_separator))
    {
        add_tag(&mut converter.tags, tag_from_text(&raw));
    }
    let author_separator = |c: char| c == ';' || c == '&';
    for raw in frontmatter_list(field("author"), author_separator)
        .into_iter()
        .chain(frontmatter_list(field("authors"), author_separator))
    {
        let raw = raw.strip_prefix("[[").unwrap_or(&raw);
        let raw = raw.strip_suffix("]]").unwrap_or(raw);
        let name = slice_units(js_trim(raw), 100);
        if !name.is_empty() {
            add_tag(
                &mut converter.tags,
                Some(SourceTag {
                    namespace: Some("author".into()),
                    name: name.to_owned(),
                }),
            );
        }
    }
    for raw in frontmatter_list(field("source"), |c| c == ';')
        .into_iter()
        .chain(frontmatter_list(field("url"), is_js_whitespace))
    {
        let tag = source_tag(&raw, converter.resolvers);
        add_tag(&mut converter.tags, tag);
    }
    let aliases: Vec<String> = frontmatter_list(field("aliases"), |c| c == ',')
        .into_iter()
        .chain(frontmatter_list(field("alias"), |c| c == ','))
        .map(|alias| js_trim(&alias).to_owned())
        .filter(|alias| !alias.is_empty())
        .collect();

    let title = {
        let chosen = frontmatter_string(field("title")).unwrap_or_else(|| input.title.to_owned());
        let cut = slice_units(js_trim(&chosen), 500);
        if cut.is_empty() {
            input.title.to_owned()
        } else {
            cut.to_owned()
        }
    };
    let candidates = |keys: &[&str]| -> Vec<String> {
        keys.iter()
            .filter_map(|key| frontmatter_string(data.get(*key)))
            .collect()
    };
    let created_candidates = candidates(&DATE_KEYS_CREATED);
    let updated_candidates = candidates(&DATE_KEYS_UPDATED);

    // The image placeholders are NUL-delimited, so a stray NUL in a damaged
    // file must not be mistaken for one.
    let mut text: String = parsed.body.chars().filter(|&c| c != NUL).collect();
    // Obsidian comments are for the author; they never render.
    if obsidian {
        text = strip_comments(&text);
    }

    let mut out: Vec<String> = Vec::new();
    let mut fence: Option<&'static str> = None;
    let mut math_block = false;
    for raw_line in text.split('\n') {
        let fence_match = fence_of(raw_line);
        if let Some(open) = fence {
            out.push(raw_line.to_owned());
            if fence_match == Some(open) {
                fence = None;
            }
            continue;
        }
        if let Some(open) = fence_match {
            fence = Some(open);
            out.push(raw_line.to_owned());
            continue;
        }
        if is_math_fence(raw_line) {
            math_block = !math_block;
            out.push(raw_line.to_owned());
            continue;
        }
        if math_block {
            out.push(raw_line.to_owned());
            continue;
        }

        let line = if obsidian {
            strip_block_id(raw_line)
        } else {
            raw_line
        };

        // `> [!warning]- Title` → the three callout kinds, or a toggle.
        if let Some((prefix, kind, fold, callout_title)) = callout_line(line) {
            let callout_title = js_trim(callout_title);
            let label = if callout_title.is_empty() {
                let mut chars = kind.chars();
                let first = chars.next().map(|c| c.to_uppercase().collect::<String>());
                format!("{}{}", first.unwrap_or_default(), chars.as_str())
            } else {
                callout_title.to_owned()
            };
            if !fold.is_empty() {
                out.push(format!("{prefix}[!TOGGLE {}]", label.replace(']', ")")));
            } else {
                out.push(format!("{prefix}[!{}]", callout_kind(kind).to_uppercase()));
                if !callout_title.is_empty() {
                    out.push(format!("{prefix}**{callout_title}**"));
                }
            }
            continue;
        }

        let rewritten = converter.rewrite_line(line);
        if !rewritten.contains(NUL) {
            out.push(rewritten);
            continue;
        }
        // An image is a block in NotaBene. Give each one a line of its own,
        // with blank lines around it so the paragraph above does not swallow
        // it, and keep a blockquote's `>` so a figure inside a callout stays
        // inside it.
        let prefix = quote_prefix(&rewritten);
        let blank = prefix.trim_end_matches(is_js_whitespace);
        for (index, piece) in rewritten[prefix.len()..].split(NUL).enumerate() {
            if index % 2 == 1 {
                let Some((alt, key)) = piece
                    .parse::<usize>()
                    .ok()
                    .and_then(|number| converter.images.get(number))
                else {
                    continue;
                };
                out.push(blank.to_owned());
                out.push(format!("{prefix}![{alt}](asset:{key})"));
                out.push(blank.to_owned());
            } else if !js_trim(piece).is_empty() {
                out.push(format!("{prefix}{}", js_trim(piece)));
            }
        }
    }

    let joined = squeeze_blank_lines(&out.join("\n"));
    let mut markdown = js_trim(&joined).to_owned();

    // A first heading that only repeats the title is the title twice: Notion
    // writes one on every page, and plenty of Obsidian notes open with one.
    if let Some((heading, end)) = first_heading(&markdown) {
        if js_trim(heading).to_lowercase() == title.to_lowercase() {
            markdown = markdown[end..].trim_start_matches('\n').to_owned();
        }
    }

    ConvertedNote {
        title,
        markdown,
        tags: converter.tags,
        aliases,
        created_candidates,
        updated_candidates,
        attachments: converter.attachments,
        warnings: converter.warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixed;
    impl Resolvers for Fixed {
        fn attachment(&mut self, href: &str) -> Option<String> {
            (href == "img.png").then(|| "dir/img.png".to_owned())
        }
        fn note_link(&mut self, href: &str) -> Option<String> {
            (href == "b c.md").then(|| "sub/b c.md".to_owned())
        }
        fn host(&mut self, url: &str) -> Option<String> {
            url.split('/').nth(2).map(str::to_lowercase)
        }
    }

    fn convert(text: &str, flavour: Flavour) -> ConvertedNote {
        convert_markdown_note(
            ConvertInput {
                text,
                flavour,
                title: "Note",
            },
            &mut Fixed,
        )
    }

    #[test]
    fn rewrites_images_links_and_callouts() {
        let note = convert(
            "Go [there](b%20c.md) and see ![x](img.png) `![x](img.png)`\n\n> [!warning]- Careful\n",
            Flavour::Markdown,
        );
        assert_eq!(
            note.markdown,
            "Go [[sub/b c.md|there]] and see\n\n![x](asset:nb-source-0)\n\n`![x](img.png)`\n\n> [!TOGGLE Careful]"
        );
        assert_eq!(note.attachments[0].reference, "dir/img.png");
    }

    #[test]
    fn reads_obsidian_tags_comments_and_block_ids() {
        let note = convert(
            "---\ntags: hub\nsource: https://www.Example.org/x\n---\n# Note\n\nText %%hidden%% #exam #2024 ^abc-1",
            Flavour::Obsidian,
        );
        assert_eq!(note.markdown, "Text  #exam #2024");
        let names: Vec<_> = note.tags.iter().map(|tag| tag.name.as_str()).collect();
        assert_eq!(names, ["hub", "example.org", "exam"]);
    }

    #[test]
    fn decodes_or_keeps_percent_escapes() {
        assert_eq!(safe_decode("a%20b"), "a b");
        assert_eq!(safe_decode("100%"), "100%");
        assert_eq!(safe_decode("%E9"), "%E9");
    }
}
