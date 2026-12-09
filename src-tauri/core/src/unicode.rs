//! Character classes, as JavaScript's regexes define them.
//!
//! The tables are generated from the JavaScript engine (`unicode_tables.rs`),
//! not taken from Rust's `char` methods: `char::is_whitespace` and JS `\s`
//! disagree about U+FEFF and U+0085, and `is_alphanumeric` is not
//! `[\p{L}\p{N}]`. A rule that moved here from TypeScript keeps its meaning.

use crate::unicode_tables::{DIACRITIC, JS_WHITESPACE, LETTER, MENTION_WORD, VOCABULARY_WORD};

fn in_table(table: &[(u32, u32)], character: char) -> bool {
    let code = character as u32;
    table
        .binary_search_by(|&(from, to)| {
            if to < code {
                std::cmp::Ordering::Less
            } else if from > code {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

/// `\p{Diacritic}`.
pub fn is_diacritic(character: char) -> bool {
    in_table(DIACRITIC, character)
}

/// `[\p{L}\p{N}_]`: a character that continues a word for a mention.
pub fn is_mention_word(character: char) -> bool {
    in_table(MENTION_WORD, character)
}

/// `[\p{L}\p{N}\p{M}]`: a character of a vocabulary word.
pub fn is_vocabulary_word(character: char) -> bool {
    in_table(VOCABULARY_WORD, character)
}

/// `\p{L}`.
pub fn is_letter(character: char) -> bool {
    in_table(LETTER, character)
}

/// JavaScript's `\s`.
pub fn is_js_whitespace(character: char) -> bool {
    in_table(JS_WHITESPACE, character)
}

/// `String.prototype.trim`.
pub fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_whitespace)
}

/// `value.replace(/\s+/g, replacement)`.
pub fn collapse_whitespace(value: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut in_space = false;
    for character in value.chars() {
        if is_js_whitespace(character) {
            if !in_space {
                out.push_str(replacement);
                in_space = true;
            }
        } else {
            out.push(character);
            in_space = false;
        }
    }
    out
}

/// A string's JavaScript `length`: UTF-16 code units.
pub fn utf16_len(value: &str) -> usize {
    value.chars().map(char::len_utf16).sum()
}

/// The UTF-16 offset of a byte offset that sits on a character boundary.
pub fn utf16_offset(value: &str, byte: usize) -> usize {
    utf16_len(&value[..byte])
}

/// The byte offset of a UTF-16 offset, rounded down to a character boundary
/// when it falls inside a surrogate pair. `None` past the end.
pub fn byte_offset(value: &str, utf16: usize) -> Option<usize> {
    let mut units = 0;
    for (byte, character) in value.char_indices() {
        if units >= utf16 {
            return Some(byte);
        }
        units += character.len_utf16();
        if units > utf16 {
            return Some(byte);
        }
    }
    (units >= utf16).then_some(value.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitespace_is_javascripts() {
        assert!(is_js_whitespace('\u{feff}'));
        assert!(!is_js_whitespace('\u{85}'));
        assert!(is_js_whitespace('\u{a0}'));
        assert_eq!(js_trim("\u{feff} a b \u{2028}"), "a b");
    }

    #[test]
    fn classes_match_their_regexes() {
        assert!(is_diacritic('\u{301}'));
        assert!(!is_diacritic('e'));
        assert!(is_mention_word('_'));
        assert!(!is_vocabulary_word('_'));
        assert!(is_vocabulary_word('\u{301}'));
        assert!(is_letter('é'));
        assert!(!is_letter('1'));
    }

    #[test]
    fn utf16_offsets_round_trip() {
        let text = "a😀é";
        assert_eq!(utf16_len(text), 4);
        assert_eq!(utf16_offset(text, 5), 3);
        assert_eq!(byte_offset(text, 3), Some(5));
        assert_eq!(byte_offset(text, 2), Some(1));
        assert_eq!(byte_offset(text, 4), Some(7));
        assert_eq!(byte_offset(text, 5), None);
    }
}
