//! What counts as one note mentioning another: whole title, whole words,
//! case-insensitive, no title under four characters.
//!
//! This was written twice, in `db/graph.rs` and `src/lib/graph/mentions.ts`,
//! with a note that changing one meant changing the other. It is now here
//! once: the graph reads it natively, the in-memory adapter and the link
//! command through WASM. Positions are byte offsets into the *original* text
//! (the bindings convert them to UTF-16 for JavaScript): a lowercased copy can
//! be a different length, and an offset from one would cut the other in the
//! wrong place.

use aho_corasick::{AhoCorasick, MatchKind};
use std::collections::HashSet;

use crate::unicode::{is_js_whitespace, is_mention_word, js_trim};

/// Titles shorter than this are never offered — "Lab" would match everywhere.
pub const MIN_MENTION_TITLE_CHARS: usize = 4;
/// Short, so the mention itself is inside the two lines the inspector shows.
pub const SNIPPET_LEAD_CHARS: usize = 24;
pub const SNIPPET_CHARS: usize = 200;

/// One character folded for case-insensitive comparison. Final sigma folds to
/// sigma, as a case-insensitive JavaScript regex treats them as one letter.
fn fold_char(character: char, out: &mut String) {
    for lower in character.to_lowercase() {
        out.push(if lower == 'ς' { 'σ' } else { lower });
    }
}

fn fold(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for character in value.chars() {
        fold_char(character, &mut out);
    }
    out
}

/// The key duplicate titles collide on; the first note to hold one keeps it.
pub fn mention_key(title: &str) -> String {
    fold(js_trim(title))
}

pub fn is_mentionable_title(title: &str) -> bool {
    js_trim(title).chars().count() >= MIN_MENTION_TITLE_CHARS
}

/// A text folded for matching, and where each folded byte came from.
pub struct FoldedText<'a> {
    original: &'a str,
    folded: String,
    /// For each byte of `folded`, the byte offset in `original` of the
    /// character it was folded from, plus one entry for the end.
    /// Empty when the folded string has identical byte boundaries.
    origin: Vec<u32>,
}

// ASCII case changes preserve offsets. Skip runs of ordinary prose in
// chunks, checking individual characters only around non-ASCII text.
fn only_ascii_changes(mut text: &str) -> bool {
    while !text.is_empty() {
        let (chunk, rest) = text.split_at(text.floor_char_boundary(256));
        if !chunk.is_ascii()
            && chunk
                .chars()
                .any(|c| !c.is_ascii() && (c == 'ς' || c.to_lowercase().ne([c])))
        {
            return false;
        }
        text = rest;
    }
    true
}

impl<'a> FoldedText<'a> {
    pub fn new(original: &'a str) -> Self {
        if only_ascii_changes(original) {
            return Self {
                original,
                folded: original.to_ascii_lowercase(),
                origin: Vec::new(),
            };
        }
        Self::by_char(original)
    }

    /// The general path, mapping every folded byte back to its character.
    fn by_char(original: &'a str) -> Self {
        let mut folded = String::with_capacity(original.len());
        let mut origin = Vec::with_capacity(original.len() + 1);
        for (byte, character) in original.char_indices() {
            let before = folded.len();
            fold_char(character, &mut folded);
            origin.resize(folded.len(), byte as u32);
            debug_assert!(folded.len() > before);
        }
        origin.push(original.len() as u32);
        FoldedText {
            original,
            folded,
            origin,
        }
    }

    pub fn as_str(&self) -> &str {
        &self.folded
    }

    /// The original byte range of a folded match. The end is the end of the
    /// original character holding the match's last folded byte.
    fn original_range(&self, start: usize, end: usize) -> (usize, usize) {
        if self.origin.is_empty() {
            return (start, end);
        }
        let from = self.origin[start] as usize;
        let last = self.origin[end - 1] as usize;
        let to = last
            + self.original[last..]
                .chars()
                .next()
                .map_or(0, char::len_utf8);
        (from, to)
    }

    fn is_whole_word(&self, start: usize, end: usize) -> bool {
        let before = self.original[..start].chars().next_back();
        let after = self.original[end..].chars().next();
        !before.is_some_and(is_mention_word) && !after.is_some_and(is_mention_word)
    }

    /// Whether a folded match starts and ends on whole original characters.
    /// A match that begins inside one character's folding (the `̇` of `i̇`)
    /// is not a match of the original text.
    fn on_boundaries(&self, start: usize, end: usize) -> bool {
        if self.origin.is_empty() {
            return true; // UTF-8 patterns always match at character boundaries.
        }
        let starts_clean = start == 0 || self.origin[start - 1] != self.origin[start];
        let ends_clean = self.origin[end] != self.origin[end - 1];
        starts_clean && ends_clean
    }
}

/// A mention found: a byte range in the original text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MentionMatch {
    pub start: usize,
    pub end: usize,
}

/// The titles worth looking for, as one automaton.
///
/// Aho-Corasick because the alternative is every title against every note: at
/// 3,000 notes that is nine million substring searches, and this is one pass
/// over each note's text whatever the number of titles.
pub struct TitleIndex<T> {
    automaton: AhoCorasick,
    targets: Vec<T>,
}

impl<T> TitleIndex<T> {
    /// `None` when no title is long enough to be offered. The first entry with
    /// a title keeps it, as it does when a bare `[[Title]]` is resolved.
    pub fn build(titles: impl IntoIterator<Item = (T, String)>) -> Option<Self> {
        let mut seen = HashSet::new();
        let mut patterns = Vec::new();
        let mut targets = Vec::new();
        for (target, title) in titles {
            if !is_mentionable_title(&title) {
                continue;
            }
            let key = mention_key(&title);
            if seen.insert(key.clone()) {
                patterns.push(key);
                targets.push(target);
            }
        }
        if patterns.is_empty() {
            return None;
        }
        // `Standard`, not leftmost: "Damping" and "Damping ratio" are both
        // mentioned by a sentence that contains the longer one.
        let automaton = AhoCorasick::builder()
            .match_kind(MatchKind::Standard)
            .build(&patterns)
            .expect("folded titles always build an automaton");
        Some(Self { automaton, targets })
    }

    /// Each target mentioned in `text`, once, with its first whole-word
    /// mention, in the order the mentions end in the text.
    pub fn mentions_in(&self, text: &FoldedText<'_>) -> Vec<(&T, MentionMatch)> {
        let mut seen = HashSet::new();
        let mut found = Vec::new();
        for hit in self.automaton.find_overlapping_iter(text.as_str()) {
            let index = hit.pattern().as_usize();
            if seen.contains(&index) || !text.on_boundaries(hit.start(), hit.end()) {
                continue;
            }
            let (start, end) = text.original_range(hit.start(), hit.end());
            if text.is_whole_word(start, end) {
                seen.insert(index);
                found.push((&self.targets[index], MentionMatch { start, end }));
            }
        }
        found
    }
}

/// The first whole-word occurrence of `title` in `text`, or `None`.
pub fn find_mention(text: &str, title: &str) -> Option<MentionMatch> {
    let index = TitleIndex::build([((), title.to_owned())])?;
    let folded = FoldedText::new(text);
    index.mentions_in(&folded).first().map(|(_, found)| *found)
}

/// The text around a mention, for the list that offers to link it. Counted in
/// characters and cut from the original, so it reads as the student wrote it.
pub fn mention_snippet(text: &str, start: usize) -> String {
    let position = text[..start].chars().count();
    let from = position.saturating_sub(SNIPPET_LEAD_CHARS);
    let cut: String = text
        .chars()
        .skip(from)
        .take(SNIPPET_CHARS)
        .map(|c| if is_js_whitespace(c) { ' ' } else { c })
        .collect();
    let cut = js_trim(&cut);
    if from > 0 {
        format!("… {cut}")
    } else {
        cut.to_owned()
    }
}

/// Replace just one whole mention within one eligible run, retaining the
/// surrounding formatting and the spelling the student actually wrote.
pub fn link_first_mention(doc: &mut serde_json::Value, id: &str, title: &str) -> bool {
    let Some(matcher) = TitleIndex::build([((), title.to_owned())]) else {
        return false;
    };
    rewrite(doc, id, js_trim(title), &matcher)
}

fn rewrite(doc: &mut serde_json::Value, id: &str, title: &str, matcher: &TitleIndex<()>) -> bool {
    use serde_json::{json, Value};
    let Some(nodes) = doc.get_mut("content").and_then(Value::as_array_mut) else {
        return false;
    };
    for (index, node) in nodes.iter_mut().enumerate() {
        match node["type"].as_str() {
            Some("codeBlock") => continue,
            Some("text") => {}
            _ => {
                if rewrite(node, id, title, matcher) {
                    return true;
                }
                continue;
            }
        }
        if node["marks"].as_array().is_some_and(|marks| {
            marks
                .iter()
                .any(|m| matches!(m["type"].as_str(), Some("code" | "link")))
        }) {
            continue;
        }
        let Some(text) = node["text"].as_str() else {
            continue;
        };
        let Some((_, range)) = matcher.mentions_in(&FoldedText::new(text)).pop() else {
            continue;
        };
        let written = &text[range.start..range.end];
        let mut parts = Vec::with_capacity(3);
        let fragment = |s: &str| {
            let mut part = node.clone();
            part["text"] = json!(s);
            part
        };
        if range.start > 0 {
            parts.push(fragment(&text[..range.start]));
        }
        parts.push(json!({"type":"wikiLink","attrs":{"noteId":id,"title":title,"label":(written != title).then_some(written)}}));
        if range.end < text.len() {
            parts.push(fragment(&text[range.end..]));
        }
        nodes.splice(index..=index, parts);
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matching_preserves_offsets_on_both_paths() {
        for prefix in ["Résumé — ", "résumé — ", "İσς ", "📚 "] {
            let text = format!("{prefix}DAMPING");
            let hit = find_mention(&text, "damping").unwrap();
            assert_eq!(&text[hit.start..hit.end], "DAMPING");
        }
        assert_eq!(FoldedText::new("άλφα ς").as_str(), "άλφα σ");
        let crossing = format!("{}İΘ", "A".repeat(255));
        assert_eq!(FoldedText::new(&crossing).as_str(), fold(&crossing));
    }

    /// The offset-preserving shortcut must find exactly what the general path
    /// finds, including next to characters whose lowercase changes length.
    #[test]
    fn shortcut_agrees_with_the_general_path() {
        const PIECES: [&str; 18] = [
            "a", "B", " ", "damping", "DAMPING", "é", "É", "İ", "ẞ", "\u{212A}", "\u{2126}", "ς",
            "Σ", "📚", "-", "\n", "x", "Ratio",
        ];
        let titles = [
            "Damping ratio",
            "damping",
            "Kelvin",
            "\u{212A}elvin",
            "Ωmega",
            "İstanbul",
        ];
        let index =
            TitleIndex::build(titles.iter().enumerate().map(|(i, t)| (i, t.to_string()))).unwrap();
        let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
        for _ in 0..20_000 {
            let mut text = String::new();
            for _ in 0..(seed % 24) {
                seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                text.push_str(PIECES[(seed >> 33) as usize % PIECES.len()]);
            }
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            let fast = FoldedText::new(&text);
            let slow = FoldedText::by_char(&text);
            assert_eq!(fast.as_str(), slow.as_str(), "{text:?}");
            let found = |folded: &FoldedText<'_>| {
                index
                    .mentions_in(folded)
                    .into_iter()
                    .map(|(i, m)| (*i, m))
                    .collect::<Vec<_>>()
            };
            let hits = found(&fast);
            assert_eq!(hits, found(&slow), "{text:?}");
            for (_, hit) in hits {
                assert!(text.is_char_boundary(hit.start) && text.is_char_boundary(hit.end));
            }
        }
    }

    #[test]
    fn whole_words_only() {
        assert_eq!(
            find_mention("See Damping here", "damping"),
            Some(MentionMatch { start: 4, end: 11 })
        );
        assert_eq!(find_mention("Underdamping", "damping"), None);
        assert_eq!(find_mention("damping_x", "damping"), None);
        assert_eq!(find_mention("Lab work", "Lab"), None);
        // An overlapping candidate is still tried.
        assert_eq!(
            find_mention("annanna anna", "anna"),
            Some(MentionMatch { start: 8, end: 12 })
        );
    }

    #[test]
    fn positions_are_in_the_original_text() {
        // `İ` lowercases to two characters; the match must map back.
        let text = "İİ ÉTUDE finale";
        let found = find_mention(text, "étude").unwrap();
        assert_eq!(&text[found.start..found.end], "ÉTUDE");
        assert_eq!(find_mention("ΟΔΟΣ x", "οδος").map(|m| m.start), Some(0));
    }

    #[test]
    fn the_index_reports_each_target_once() {
        let index = TitleIndex::build([
            ("a", "Damping".to_owned()),
            ("b", "Damping ratio".to_owned()),
            ("dup", "damping".to_owned()),
            ("short", "Lab".to_owned()),
        ])
        .unwrap();
        let text = FoldedText::new("damping ratio, then damping again");
        let found: Vec<&str> = index
            .mentions_in(&text)
            .into_iter()
            .map(|(t, _)| *t)
            .collect();
        assert_eq!(found, ["a", "b"]);
    }

    #[test]
    fn snippets_lead_into_the_mention() {
        let text = format!("{} Damping\nhere", "x".repeat(30));
        let found = find_mention(&text, "damping").unwrap();
        assert_eq!(
            mention_snippet(&text, found.start),
            format!("… {} Damping here", "x".repeat(23))
        );
        assert_eq!(mention_snippet(" Damping", 1), "Damping");
    }
}
