//! Text folding, matched to the search index.
//!
//! SQLite's `notes_fts` is built with `unicode61 remove_diacritics 2`, so
//! `résumé` and `resume` are one token there. Anything that compares text to
//! what FTS5 would have matched — the in-memory adapter's ranking, keyword
//! derivation for retrieval — folds the same way, or a French note answers on
//! the desktop build and not in `pnpm dev`.
//!
//! Deliberately different from `vocabulary::fold_key`, which keeps length.

use unicode_normalization::UnicodeNormalization;

use crate::unicode::is_diacritic;

/// `value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase()`.
pub fn search_fold(value: &str) -> String {
    let stripped: String = value.nfd().filter(|&c| !is_diacritic(c)).collect();
    // `str::to_lowercase`, not per character: it applies the final-sigma rule
    // exactly as JavaScript's `toLowerCase` does.
    stripped.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_accents_and_case() {
        assert_eq!(search_fold("Résumé"), "resume");
        assert_eq!(search_fold("ÉCOLE"), "ecole");
        assert_eq!(search_fold("ΟΔΟΣ"), "οδος");
        assert_eq!(search_fold("Straße"), "straße");
    }
}
