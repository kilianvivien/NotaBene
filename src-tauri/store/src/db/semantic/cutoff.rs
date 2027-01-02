//! Which scores count as a match. Each model has its own scale, so a number
//! that is right for one is meaningless for another.

/// The names the two optional models publish their vectors under. A change to
/// a model file or to how it is run needs a new name, or old vectors stay.
pub const E5: &str = "multilingual-e5-small/614241f6";
pub const MISTRAL: &str = "mistral-embed/2";
/// How the names of macOS's contextual model start. A Mac without it uses the
/// older pair of sentence models, whose scores are on another scale.
pub const CONTEXTUAL: &str = "apple-contextual/";

/// Whether every language shares one scale, so that any two vectors compare.
pub(super) fn multilingual(model: &str) -> bool {
    matches!(model, E5 | MISTRAL)
}

/// Notes needed before the middle of the library means anything.
pub(super) const MIN_BASELINE: usize = 8;

pub(super) struct Cutoff {
    /// How far the best row must stand above the median note of the library.
    /// A question in French scores higher against everything than one in
    /// English, so for a model that reads both, no fixed score is right. The
    /// median is that of the notes in the question's language.
    pub lift: Option<f32>,
    /// What the lift gains each time the library doubles past twenty notes.
    /// The best of many unrelated notes scores higher than the best of a few.
    pub growth: f32,
    /// The lowest score that counts, where there is no lift to go by.
    pub floor: f32,
    /// Furthest below the best row that a row may be.
    pub margin: f32,
    /// Past this many rows, only scores of `strong` or more are kept.
    pub weak_rows: usize,
    pub strong: f32,
}

/// Set on the development half of `src/lib/eval/accuracy.json` only.
pub(super) fn of(model: &str, language: &str, words: usize) -> Option<Cutoff> {
    let plain = |floor| Cutoff {
        lift: None,
        growth: 0.,
        floor,
        margin: f32::INFINITY,
        weak_rows: usize::MAX,
        strong: floor,
    };
    Some(match (model, language) {
        (E5, _) => Cutoff {
            lift: Some(0.06),
            margin: 0.03,
            ..plain(0.82)
        },
        (MISTRAL, _) => Cutoff {
            lift: Some(0.055),
            margin: 0.03,
            ..plain(0.75)
        },
        (name, _) if name.starts_with(CONTEXTUAL) => Cutoff {
            lift: Some(0.2),
            growth: 0.02,
            margin: 0.06,
            ..plain(0.6)
        },
        // Apple's older English and French models have very different cosine
        // distributions. Short queries and long passages keep the
        // conservative floor. English natural-language questions score lower
        // against note prose (semantic_search_development), so the weaker
        // band is limited to two results.
        (_, "en") if (5..=24).contains(&words) => Cutoff {
            weak_rows: 2,
            strong: 0.55,
            ..plain(0.42)
        },
        (_, "en") => plain(0.55),
        (_, "fr") => plain(0.95),
        _ => return None,
    })
}
