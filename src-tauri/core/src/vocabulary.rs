//! Words, as the vocabulary sees them; moved from `src/lib/vocabulary/text.ts`.
//!
//! Deliberately not `fold::search_fold`. That fold matches the search index,
//! which throws accents away. This module keeps the spelling and folds only to
//! *compare*, one code point at a time, so a folded prefix is always exactly as
//! long as the text it came from and the rest of a term can be cut off it by
//! position.

use unicode_normalization::UnicodeNormalization;

use crate::unicode::{collapse_whitespace, is_letter, is_vocabulary_word, js_trim};

pub fn is_vocabulary_word_character(character: char) -> bool {
    is_vocabulary_word(character)
}

/// NFC and single spaces: the form every term is stored and compared in.
pub fn normalize_term(value: &str) -> String {
    let nfc: String = value.nfc().collect();
    collapse_whitespace(js_trim(&nfc), " ")
}

/// One code point, without its accent and in lower case — always exactly one
/// code point back, which is what keeps `fold_key` length-preserving.
fn fold_code_point(character: char) -> char {
    let base = character.nfd().next().unwrap_or(character);
    base.to_lowercase().next().unwrap_or(base)
}

/// The comparison key for a term: accent- and case-insensitive, and the same
/// number of code points as its (NFC) input.
pub fn fold_key(value: &str) -> String {
    value.nfc().map(fold_code_point).collect()
}

pub fn code_point_length(value: &str) -> usize {
    value.chars().count()
}

/// A run of word characters starting at `from`; returns its end.
fn run_end(text: &str, from: usize) -> usize {
    text[from..]
        .char_indices()
        .find(|&(_, c)| !is_vocabulary_word(c))
        .map_or(text.len(), |(offset, _)| from + offset)
}

/// Every word in a passage, in order, spelled as written (NFC): letters,
/// digits and marks, optionally joined by hyphens ("laissez-faire").
/// Apostrophes split, because French elides an article onto the word.
pub fn words_in(text: &str) -> Vec<String> {
    let text: String = text.nfc().collect();
    let mut words = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let Some(character) = text[at..].chars().next() else {
            break;
        };
        if !is_vocabulary_word(character) {
            at += character.len_utf8();
            continue;
        }
        let start = at;
        let mut end = run_end(&text, at);
        // `(?:-[\p{L}\p{N}\p{M}]+)*`: a hyphen joins only when a word follows.
        while text[end..].starts_with('-') {
            let next = end + 1;
            match text[next..].chars().next() {
                Some(c) if is_vocabulary_word(c) => end = run_end(&text, next),
                _ => break,
            }
        }
        words.push(text[start..end].to_owned());
        at = end;
    }
    words
}

/// The partial word ending `text`, or `""` when it ends on anything else;
/// a trailing hyphen is allowed so "laissez-" still completes.
pub fn word_at_end(text: &str) -> &str {
    // `[\p{L}\p{N}\p{M}]+(?:-[\p{L}\p{N}\p{M}]*)*$`, read from the end.
    let mut start = text.len();
    let mut last_word_start: Option<usize> = None;
    for (offset, character) in text.char_indices().rev() {
        if is_vocabulary_word(character) {
            start = offset;
            last_word_start = Some(offset);
        } else if character == '-' {
            start = offset;
        } else {
            break;
        }
    }
    // The match must begin with a word character: leading hyphens are not
    // part of it.
    let Some(_) = last_word_start else { return "" };
    let candidate = &text[start..];
    let trimmed = candidate.trim_start_matches('-');
    // `--` inside is fine (`-[…]*` may be empty), but the first segment must
    // be a word run, which skipping leading hyphens guarantees.
    trimmed
}

/// True for a spelling with no upper case in it.
pub fn is_lower_case(value: &str) -> bool {
    value == value.to_lowercase()
}

fn has_upper(character: char) -> bool {
    let lower: String = character.to_lowercase().collect();
    lower.chars().ne(std::iter::once(character))
}

/// Carry the case the student is typing onto the completion. A term with
/// capitals of its own ("Schrödinger", "ATP") keeps them; a lower-case term
/// follows what was typed.
pub fn adapt_case(term: &str, typed: &str) -> String {
    if !is_lower_case(term) {
        return term.to_owned();
    }
    let letters: Vec<char> = typed.chars().filter(|&c| is_letter(c)).collect();
    if letters.len() >= 2 && letters.iter().all(|&c| has_upper(c)) {
        return term.to_uppercase();
    }
    if let Some(first) = typed.chars().next() {
        if has_upper(first) {
            let mut chars = term.chars();
            let head = chars
                .next()
                .map(|c| c.to_uppercase().collect::<String>())
                .unwrap_or_default();
            return head + chars.as_str();
        }
    }
    term.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fold_key_keeps_length() {
        assert_eq!(fold_key("Schrödinger"), "schrodinger");
        assert_eq!(fold_key("e\u{301}cole"), "ecole");
        assert_eq!(fold_key("İstanbul").chars().count(), 8);
    }

    #[test]
    fn words_split_on_apostrophes_and_join_on_hyphens() {
        assert_eq!(
            words_in("l'enzyme du laissez-faire - x- -y"),
            ["l", "enzyme", "du", "laissez-faire", "x", "y"]
        );
        assert_eq!(word_at_end("le laissez-"), "laissez-");
        assert_eq!(word_at_end("Schröd"), "Schröd");
        assert_eq!(word_at_end("word "), "");
        assert_eq!(word_at_end("--"), "");
        assert_eq!(word_at_end("a--b"), "a--b");
    }

    #[test]
    fn case_follows_the_typing() {
        assert_eq!(adapt_case("enzyme", "En"), "Enzyme");
        assert_eq!(adapt_case("enzyme", "ENZ"), "ENZYME");
        assert_eq!(adapt_case("ATP", "a"), "ATP");
        assert_eq!(adapt_case("enzyme", "en"), "enzyme");
        assert_eq!(normalize_term("  e\u{301}cole \n libre "), "école libre");
    }
}
