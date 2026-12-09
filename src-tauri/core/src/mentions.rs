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
    /// character it was folded from; one extra entry for the end.
    origin: Vec<u32>,
}

impl<'a> FoldedText<'a> {
    pub fn new(original: &'a str) -> Self {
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

#[cfg(test)]
mod tests {
    use super::*;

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
