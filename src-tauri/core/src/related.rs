//! Which notes are about the same thing as this one.
//!
//! Shared by native MCP and the webview. Each lexical result carries the
//! words that explain it. The pre-migration fixtures pin ordering and scores.

use std::collections::HashMap;

use serde_json::Value;

use crate::fold::search_fold;
use crate::review::document::{children, sections, text};
use crate::unicode::{
    byte_offset, collapse_whitespace, is_letter, is_mention_word, js_trim, utf16_len,
};

/// Rows shown, and the most a similarity pass is ever asked about.
pub const MAX_RELATED: usize = 5;
/// Enough to describe a note; FTS prefix terms cost more than they find past it.
const MAX_KEY_TERMS: usize = 14;
const TITLE_WEIGHT: f64 = 4.0;
const HEADING_WEIGHT: f64 = 2.0;
const TERMS_SHOWN: usize = 3;
/// One shared word is a coincidence.
const MIN_SHARED: usize = 2;
/// Less than this much of what sets the note apart is not being about it.
const MIN_SHARE: f64 = 0.12;
/// A row far below the best one is there because the list had room.
const MIN_OF_BEST: f64 = 0.35;
const SAME_COURSE: f64 = 1.1;
/// On the training split, weaker alternatives include many near-duplicate
/// distractors, especially in French. Prefer fewer, high-confidence results.
const MIN_RELATIVE_SIMILARITY: f64 = 0.98;
const EXCERPT_UNITS: usize = 800;

/// `transcription.heading` and `transcription.provenanceOf` in both locales,
/// whatever the app is in now. A test reads the locale files.
const TRANSCRIPT_HEADINGS: [&str; 2] = ["Transcript", "Transcription"];
const TRANSCRIPT_PREFIXES: [&str; 2] = ["Transcript of", "Transcription de"];

/// `STOPWORDS` in `src/lib/search/keywords.ts`. A test reads that file.
#[rustfmt::skip]
const STOPWORDS: &[&str] = &[
    // English
    "a", "about", "after", "again", "all", "also", "am", "an", "and", "any", "are", "as", "at",
    "be", "because", "been", "before", "being", "between", "both", "but", "by", "can", "could",
    "did", "do", "does", "doing", "done", "down", "during", "each", "explain", "few", "for",
    "from", "further", "give", "had", "has", "have", "having", "he", "her", "here", "hers", "him",
    "his", "how", "i", "if", "in", "into", "is", "it", "its", "just", "know", "like", "me",
    "mean", "means", "more", "most", "much", "my", "no", "nor", "not", "of", "off", "on", "once",
    "only", "or", "other", "our", "out", "over", "own", "said", "same", "say", "says", "she",
    "should", "so", "some", "som", "such", "tell", "than", "that", "the", "their", "them", "then",
    "there", "these", "they", "this", "those", "through", "to", "too", "under", "until", "up",
    "very", "was", "we", "were", "what", "when", "where", "which", "while", "who", "whom",
    "whose", "why", "will", "with", "would", "you", "your",
    // French
    "alors", "au", "aux", "aussi", "autre", "avait", "avec", "avoir", "bien", "ca", "car", "ce",
    "cela", "ces", "cet", "cette", "ceux", "chaque", "comme", "comment", "dans", "de", "des",
    "donc", "dont", "du", "elle", "elles", "en", "encore", "est", "et", "etait", "etaient",
    "etre", "eux", "explique", "expliquer", "fait", "faire", "ici", "il", "ils", "je", "la", "le",
    "les", "leur", "leurs", "lui", "ma", "mais", "me", "meme", "mes", "moi", "mon", "ne", "ni",
    "nos", "notre", "nous", "on", "ont", "ou", "par", "parce", "pas", "peut", "plus", "pour",
    "pourquoi", "quand", "que", "quel", "quelle", "quelles", "quels", "qui", "quoi", "sa", "sans",
    "se", "ses", "si", "son", "sont", "sous", "sur", "ta", "te", "tes", "toi", "ton", "tous",
    "tout", "toute", "toutes", "tu", "un", "une", "vos", "votre", "vous", "y",
];

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyTerm {
    /// What is searched for: folded and without a plural ending, because the
    /// index matches prefixes.
    pub key: String,
    /// As the student wrote it.
    pub text: String,
    pub weight: f64,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub note_id: String,
    pub title: String,
    pub course_id: Option<String>,
    pub doc: Value,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Related {
    pub note_id: String,
    pub title: String,
    pub course_id: Option<String>,
    /// The shared words, the most telling first.
    pub terms: Vec<String>,
    /// The note both are linked with, where that is the reason.
    pub via: Option<String>,
    /// The reason is the meaning, as the search model reads both notes.
    #[cfg_attr(feature = "bindings", ts(optional, as = "Option<bool>"))]
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub close: bool,
}

/// A transcript in a note of its own, rather than one appended to a lecture.
pub fn is_transcript_note(doc: &Value) -> bool {
    let Some(first) = children(doc)
        .first()
        .filter(|node| node["type"] == "paragraph")
    else {
        return false;
    };
    let line = text(first);
    TRANSCRIPT_PREFIXES.iter().any(|prefix| {
        line.strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with(' '))
    }) && children(first)
        .iter()
        .any(|node| node["type"] == "wikiLink")
}

/// The notes a document links to, in reading order, repeats included.
pub fn outgoing_link_ids(doc: &Value) -> Vec<String> {
    fn visit(node: &Value, ids: &mut Vec<String>) {
        if node["type"] == "wikiLink" {
            if let Some(id) = node["attrs"]["noteId"].as_str() {
                ids.push(id.to_owned());
            }
        }
        for child in children(node) {
            visit(child, ids);
        }
    }
    let mut ids = Vec::new();
    for node in children(doc) {
        visit(node, &mut ids);
    }
    ids
}

/// `/[\p{L}\p{N}]+/gu`. The mention class is that plus the underscore.
pub fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| c == '_' || !is_mention_word(c))
        .filter(|word| !word.is_empty())
}

/// Short tokens survive when they carry a digit or were written in capitals:
/// `SN2`, `pH` and `TP` are exactly the terms a student searches for.
fn is_content_word(word: &str, folded: &str) -> bool {
    !folded.is_empty()
        && !STOPWORDS.contains(&folded)
        && (utf16_len(folded) >= 3
            || word.bytes().any(|b| b.is_ascii_digit())
            // `\p{Lu}`: Rust's property also holds Roman numerals, which are
            // numbers rather than letters.
            || word.chars().any(|c| is_letter(c) && c.is_uppercase()))
}

/// A plural and its singular are one word. Crude on purpose: a stem is only
/// ever used as a prefix, so cutting too little is harmless.
fn stem(folded: &str) -> &str {
    let mut tail = folded.chars().rev();
    let plural =
        matches!(tail.next(), Some('s' | 'x')) && tail.next().is_some_and(|before| before != 's');
    if plural && utf16_len(folded) > 4 {
        &folded[..folded.len() - 1]
    } else {
        folded
    }
}

/// English or French, by the small words of a text. `None` when they do not
/// say, as in most titles and short questions.
pub fn language(text: &str) -> Option<&'static str> {
    let first_french = STOPWORDS.iter().position(|word| *word == "alors")?;
    let (english, french) = STOPWORDS.split_at(first_french);
    let (mut en, mut fr) = (0, 0);
    for word in words(text) {
        let word = search_fold(word);
        // "a" is a French verb too, and its accent is folded away.
        if word == "a" {
            continue;
        }
        match (
            english.contains(&word.as_str()),
            french.contains(&word.as_str()),
        ) {
            (true, false) => en += 1,
            (false, true) => fr += 1,
            _ => (),
        }
    }
    match en.cmp(&fr) {
        std::cmp::Ordering::Greater => Some("en"),
        std::cmp::Ordering::Less => Some("fr"),
        std::cmp::Ordering::Equal => None,
    }
}

/// The folded small words, for the helper that runs Apple's model.
pub fn small_words() -> String {
    STOPWORDS.join(",")
}

/// What a question asks about, as prefixes the index can look up.
pub fn question_keys(question: &str) -> Vec<String> {
    let mut keys: Vec<String> = Vec::new();
    for word in words(question) {
        let end = word.as_ptr() as usize - question.as_ptr() as usize + word.len();
        // The start of "qu'est-ce" and "l'action" is not a word.
        if utf16_len(word) <= 2 && question[end..].starts_with(['\'', '’']) {
            continue;
        }
        let folded = search_fold(word);
        if !is_content_word(word, &folded) {
            continue;
        }
        // Only ever a prefix, so "famil" finds both "family" and "families".
        let key = ["ies", "oes"]
            .iter()
            .find_map(|end| folded.strip_suffix(end).filter(|stem| stem.len() >= 4))
            .unwrap_or_else(|| stem(&folded));
        if !keys.iter().any(|known| known == key) {
            keys.push(key.to_owned());
        }
    }
    keys
}

struct Block {
    text: String,
    heading: bool,
}

/// The note's own blocks: what was said in the room is not what it is about.
fn own_blocks(doc: &Value) -> Vec<Block> {
    fn visit(node: &Value, blocks: &mut Vec<Block>) {
        match node["type"].as_str() {
            Some("codeBlock") => {}
            Some(kind @ ("paragraph" | "heading")) => blocks.push(Block {
                text: text(node),
                heading: kind == "heading",
            }),
            _ => {
                for child in children(node) {
                    visit(child, blocks);
                }
            }
        }
    }
    let headings = TRANSCRIPT_HEADINGS.map(String::from);
    let said = sections(doc, &headings);
    let mut blocks = Vec::new();
    for (index, node) in children(doc).iter().enumerate() {
        if !said.iter().any(|(range, _)| range.contains(&index)) {
            visit(node, &mut blocks);
        }
    }
    blocks
}

/// What the on-device sentence model is shown of a note.
pub fn excerpt(title: &str, doc: &Value) -> String {
    let mut line = own_text(title, doc);
    // A cut inside a surrogate pair moves back to before it, where
    // JavaScript's `slice` would leave half a character.
    if let Some(end) = byte_offset(&line, EXCERPT_UNITS) {
        line.truncate(end);
    }
    line
}

fn own_text(title: &str, doc: &Value) -> String {
    let mut parts = vec![title.to_owned()];
    parts.extend(own_blocks(doc).into_iter().map(|block| block.text));
    collapse_whitespace(&parts.join(" "), " ")
}

// Split at word boundaries where possible, including a bounded fallback for
// long unbroken OCR output. The first note excerpt stays byte-for-byte identical
// to the Related notes cache key.
fn passages(mut line: &str) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        line = js_trim(line);
        if line.is_empty() {
            return None;
        }
        let mut end = byte_offset(line, EXCERPT_UNITS).unwrap_or(line.len());
        if end < line.len() {
            if let Some(space) = line[..end]
                .rfind(char::is_whitespace)
                .filter(|i| *i >= end / 2)
            {
                end = space;
            }
        }
        let (part, rest) = line.split_at(end);
        line = rest;
        Some(part)
    })
}

pub fn page_excerpts(page: &str) -> impl Iterator<Item = &str> {
    passages(page).take(16)
}

/// Each window carries its one-based transcript anchor, or zero for prose.
/// Several windows can share an anchor. The store keys them by ordinal.
pub fn semantic_excerpts(title: &str, doc: &Value) -> Vec<(usize, String)> {
    let own = own_text(title, doc);
    let end = byte_offset(&own, EXCERPT_UNITS).unwrap_or(own.len());
    let mut result = vec![(0, own[..end].to_owned())];
    if !is_transcript_note(doc) && end < own.len() {
        let start = own[..end]
            .rfind(' ')
            .filter(|i| *i >= end / 2)
            .unwrap_or(end);
        result.extend(passages(&own[start..]).take(31).map(|p| (0, p.to_owned())));
    }
    let limit = result.len() + 128;
    let ranges = if is_transcript_note(doc) {
        // Standalone transcripts start with a provenance link, without a
        // section heading or duration line.
        vec![(1..children(doc).len(), None)]
    } else {
        sections(doc, &TRANSCRIPT_HEADINGS.map(String::from))
            .into_iter()
            .map(|(range, id)| (range.start + 2..range.end, Some(id)))
            .collect()
    };
    for (range, recording) in ranges {
        let mut start = 0;
        let mut line = String::new();
        let mut previous = None;
        for index in range {
            let block = &children(doc)[index];
            let Some(anchor) = crate::doc::AudioAnchor::read(&block["attrs"]["audioAnchor"]) else {
                continue;
            };
            if recording
                .as_ref()
                .is_some_and(|id| id != &anchor.recording_id)
            {
                continue;
            }
            let body = collapse_whitespace(&text(block), " ");
            for part in passages(&body) {
                let changed = previous.as_ref() != Some(&anchor.recording_id);
                if !line.is_empty()
                    && (changed || utf16_len(&line) + 1 + utf16_len(part) > EXCERPT_UNITS)
                {
                    result.push((start, std::mem::take(&mut line)));
                    if result.len() >= limit {
                        return result;
                    }
                }
                if line.is_empty() {
                    start = index + 1;
                } else {
                    line.push(' ');
                }
                line.push_str(part);
                previous = Some(anchor.recording_id.clone());
            }
        }
        if !line.is_empty() {
            result.push((start, line));
        }
        if result.len() >= limit {
            break;
        }
    }
    result
}

pub fn key_terms(title: &str, doc: &Value) -> Vec<KeyTerm> {
    struct Seen {
        text: String,
        place: f64,
        count: f64,
    }
    let mut order: Vec<String> = Vec::new();
    let mut found: HashMap<String, Seen> = HashMap::new();
    let mut add = |line: &str, place: f64| {
        for word in words(line) {
            let folded = search_fold(word);
            if !is_content_word(word, &folded) {
                continue;
            }
            let key = stem(&folded);
            if let Some(seen) = found.get_mut(key) {
                seen.count += 1.0;
                seen.place = seen.place.max(place);
            } else {
                order.push(key.to_owned());
                found.insert(
                    key.to_owned(),
                    Seen {
                        text: word.to_owned(),
                        place,
                        count: 1.0,
                    },
                );
            }
        }
    };
    add(title, TITLE_WEIGHT);
    for block in own_blocks(doc) {
        add(
            &block.text,
            if block.heading { HEADING_WEIGHT } else { 1.0 },
        );
    }

    let mut terms: Vec<KeyTerm> = order
        .into_iter()
        // A bare number (a year, a page, "Week 4") finds every other one.
        .filter(|key| !key.bytes().all(|b| b.is_ascii_digit()))
        .filter_map(|key| {
            let seen = found.remove(&key)?;
            Some(KeyTerm {
                // Short words are rarely what a note is about.
                weight: seen.place
                    * (1.0 + seen.count.ln())
                    * (utf16_len(&key) as f64 / 6.0).min(1.0),
                key,
                text: seen.text,
            })
        })
        .collect();
    terms.sort_by(|left, right| right.weight.total_cmp(&left.weight));
    terms.truncate(MAX_KEY_TERMS);
    terms
}

/// Which of `terms` a candidate holds, in its title or in what was written.
fn shared_terms<'a>(terms: &'a [KeyTerm], title: &str, body: &str) -> Vec<&'a KeyTerm> {
    let mut tokens = std::collections::HashSet::new();
    let mut read = |line: &str| {
        let folded = search_fold(line);
        tokens.extend(words(&folded).map(str::to_owned));
    };
    read(title);
    read(body);
    terms
        .iter()
        .filter(|term| {
            // A short key as a prefix is a different word: "cell" is not "cellist".
            if utf16_len(&term.key) < 5 {
                tokens.iter().any(|token| stem(token) == term.key)
            } else {
                tokens.iter().any(|token| token.starts_with(&term.key))
            }
        })
        .collect()
}

pub fn rank(course_id: Option<&str>, terms: &[KeyTerm], candidates: &[Candidate]) -> Vec<Related> {
    // Three identical bodies on the shortlist suggest a copied template.
    // Keep independently meaningful titles, as in related.ts.
    let bodies: Vec<_> = candidates
        .iter()
        .map(|candidate| {
            own_blocks(&candidate.doc)
                .into_iter()
                .map(|block| block.text)
                .collect::<Vec<_>>()
                .join(" ")
        })
        .collect();
    let mut copies = HashMap::new();
    for body in &bodies {
        *copies.entry(body).or_insert(0) += 1;
    }
    let shared: Vec<_> = candidates
        .iter()
        .zip(&bodies)
        .map(|(candidate, body)| {
            let text = if copies[body] >= 3 { "" } else { body.as_str() };
            (candidate, shared_terms(terms, &candidate.title, text))
        })
        .collect();
    let mut holders: HashMap<&str, f64> = HashMap::new();
    for (_, terms) in &shared {
        for term in terms {
            *holders.entry(&term.key).or_default() += 1.0;
        }
    }
    // A word half the candidates hold says little about any of them.
    let value = |term: &KeyTerm| {
        let held = holders.get(term.key.as_str()).copied().unwrap_or(1.0);
        term.weight * (1.0 + candidates.len() as f64 / held).ln()
    };
    let total = match terms.iter().map(|term| term.weight).sum::<f64>() {
        0.0 => 1.0,
        sum => sum,
    };

    let mut scored: Vec<_> = shared
        .into_iter()
        .filter(|(_, terms)| {
            terms.len() >= MIN_SHARED
                && terms.iter().map(|term| term.weight).sum::<f64>() / total >= MIN_SHARE
        })
        .map(|(candidate, mut terms)| {
            let course =
                if candidate.course_id.is_some() && candidate.course_id.as_deref() == course_id {
                    SAME_COURSE
                } else {
                    1.0
                };
            let score = terms.iter().map(|term| value(term)).sum::<f64>() * course;
            terms.sort_by(|left, right| value(right).total_cmp(&value(left)));
            (candidate, terms, score)
        })
        .collect();
    scored.sort_by(|left, right| right.2.total_cmp(&left.2));
    let best = scored.first().map_or(0.0, |row| row.2);
    scored
        .into_iter()
        .filter(|(_, _, score)| *score >= best * MIN_OF_BEST)
        .take(MAX_RELATED)
        .map(|(candidate, terms, _)| Related {
            note_id: candidate.note_id.clone(),
            title: candidate.title.clone(),
            course_id: candidate.course_id.clone(),
            terms: terms
                .into_iter()
                .take(TERMS_SHOWN)
                .map(|term| term.text.clone())
                .collect(),
            via: None,
            close: false,
        })
        .collect()
}

/// Let a local model drop weak alternatives from the lexical list. It never
/// adds a row or a reason, and scores that are not one per row are ignored.
pub fn prune(related: Vec<Related>, scores: &[f64]) -> Vec<Related> {
    let usable = scores.len() == related.len()
        && scores
            .iter()
            .all(|score| score.is_finite() && score.abs() <= 1.001);
    let best = scores.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if !usable || best <= 0.0 {
        return related;
    }
    related
        .into_iter()
        .zip(scores)
        .enumerate()
        // Keep the strongest lexical match even if the language is ambiguous.
        .filter(|(index, (_, score))| *index == 0 || **score >= best * MIN_RELATIVE_SIMILARITY)
        .map(|(_, (row, _))| row)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn long_passages_keep_the_related_key_and_original_audio_anchor() {
        let body = format!("{} 🌱 conclusion", "é".repeat(798));
        let doc = json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":body}]},
            {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"Transcript"}]},
            {"type":"paragraph","content":[{"type":"text","text":"5:00 · English"}]},
            {"type":"paragraph","attrs":{"audioAnchor":{"recordingId":"rec","offsetMs":1200}},
              "content":[{"type":"text","text":body}]}
        ]});
        let rows = semantic_excerpts("A", &doc);
        assert_eq!(rows[0].1, excerpt("A", &doc));
        assert_eq!(rows[1], (0, "🌱 conclusion".into()));
        assert_eq!(rows[2].0, 4);
        assert_eq!(rows[3], (4, "🌱 conclusion".into()));
        assert!(rows.iter().all(|(_, part)| utf16_len(part) <= 800));
        assert_eq!(page_excerpts(&"a".repeat(20000)).count(), 16);
    }

    #[test]
    fn standalone_transcripts_retain_the_first_anchor_of_each_window() {
        let spoken = |id: &str, body: &str| {
            json!({"type":"paragraph",
            "attrs":{"audioAnchor":{"recordingId":id,"offsetMs":1000}},
            "content":[{"type":"text","text":body}]})
        };
        let doc = json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":"Transcription de "},
                {"type":"wikiLink","attrs":{"noteId":"one","title":"Cours"}}]},
            spoken("rec", &"é".repeat(800)),spoken("rec","suite"),spoken("rec","ici"),spoken("other","fin")
        ]});
        let rows = semantic_excerpts("Cours", &doc);
        assert_eq!(
            rows[1..],
            [
                (2, "é".repeat(800)),
                (3, "suite ici".into()),
                (5, "fin".into())
            ]
        );
    }

    #[test]
    fn matches_the_typescript_rules_on_the_shared_corpus() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../src/lib/related/fixtures/parity.json"
        ))
        .unwrap();
        let notes: Vec<Candidate> = fixture["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|note| Candidate {
                note_id: note["id"].as_str().unwrap().into(),
                title: note["title"].as_str().unwrap().into(),
                course_id: note["courseId"].as_str().map(String::from),
                doc: note["doc"].clone(),
            })
            .collect();
        assert!(notes.len() > 20);
        for (note, expected) in notes.iter().zip(fixture["notes"].as_array().unwrap()) {
            let terms = key_terms(&note.title, &note.doc);
            let wanted = expected["terms"].as_array().unwrap();
            assert_eq!(terms.len(), wanted.len(), "{}", note.note_id);
            for (term, wanted) in terms.iter().zip(wanted) {
                assert_eq!(json!([term.key, term.text]), json!([wanted[0], wanted[1]]));
                assert!((term.weight - wanted[2].as_f64().unwrap()).abs() < 1e-9);
            }
            assert_eq!(excerpt(&note.title, &note.doc), expected["excerpt"]);
            assert_eq!(is_transcript_note(&note.doc), expected["transcript"]);
            assert_eq!(json!(outgoing_link_ids(&note.doc)), expected["links"]);
            let others: Vec<_> = notes
                .iter()
                .filter(|other| other.note_id != note.note_id)
                .cloned()
                .collect();
            let rows: Vec<_> = rank(note.course_id.as_deref(), &terms, &others)
                .into_iter()
                .map(|row| json!([row.note_id, row.terms]))
                .collect();
            assert_eq!(json!(rows), expected["ranked"], "{}", note.note_id);
        }
    }

    #[test]
    fn word_lists_are_the_webviews() {
        let keywords = include_str!("../../../src/lib/search/keywords.ts");
        let list = keywords.split_once("new Set([").unwrap().1;
        let list = list.split_once("]);").unwrap().0;
        let words: Vec<_> = list.split('\'').skip(1).step_by(2).collect();
        assert_eq!(words, STOPWORDS);
        for (index, locale) in [
            include_str!("../../../src/locales/en/common.json"),
            include_str!("../../../src/locales/fr/common.json"),
        ]
        .into_iter()
        .enumerate()
        {
            let strings: Value = serde_json::from_str(locale).unwrap();
            let strings = &strings["transcription"];
            assert_eq!(strings["heading"], TRANSCRIPT_HEADINGS[index]);
            assert_eq!(strings["provenanceOf"], TRANSCRIPT_PREFIXES[index]);
        }
    }

    #[test]
    fn a_question_is_read_for_its_language_and_its_telling_words() {
        assert_eq!(language("Why does the heart beat faster?"), Some("en"));
        assert_eq!(language("Pourquoi le cœur bat-il plus vite ?"), Some("fr"));
        assert_eq!(language("Il a mangé"), Some("fr"));
        assert_eq!(language("mitochondria"), None);
        assert_eq!(
            question_keys("Qu’est-ce que l'action des familles de Volcanoes et le pH ?"),
            ["action", "famille", "volcan", "ph"]
        );
        assert_eq!(question_keys("families, family"), ["famil", "family"]);
    }

    #[test]
    fn similarity_only_removes_rows_and_ignores_bad_scores() {
        let rows: Vec<Related> = ["one", "two", "three"]
            .map(|id| Related {
                note_id: id.into(),
                title: id.into(),
                course_id: None,
                terms: vec![],
                via: None,
                close: false,
            })
            .into();
        let kept = |scores: &[f64]| prune(rows.clone(), scores).len();
        assert_eq!(kept(&[0.95, 0.94, 0.88]), 2);
        assert_eq!(kept(&[0.5, 0.95, 0.95]), 3);
        for bad in [
            &[0.95, f64::NAN, 0.5][..],
            &[0.9, 0.1],
            &[],
            &[2.0, 0.1, 0.1],
            &[-0.2, -0.5, -0.9],
        ] {
            assert_eq!(kept(bad), 3, "{bad:?}");
        }
    }
}
