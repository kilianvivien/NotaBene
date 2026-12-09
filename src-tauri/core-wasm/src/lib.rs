//! The webview's binding to `notabene-core`.
//!
//! Thin on purpose: each export converts at the boundary (strings in, UTF-16
//! offsets out, JSON for anything structured) and calls the core. No rule
//! lives here. The TypeScript side reaches these only through
//! `src/lib/core/index.ts`.

use notabene_core::{doc, doc_text, fold, markdown, mentions, unicode, vocabulary};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = coreVersion)]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

fn contract_result(result: Result<String, doc::ContractError>) -> String {
    match result {
        Ok(value) => format!(r#"{{"ok":true,"value":{value}}}"#),
        Err(error) => serde_json::json!({
            "ok": false,
            "path": error.path,
            "message": error.message,
        })
        .to_string(),
    }
}

/// `NoteDocSchema.safeParse(JSON.parse(json))`, as JSON:
/// `{ ok: true, value }` or `{ ok: false, path, message }`.
#[wasm_bindgen(js_name = parseNoteDoc)]
pub fn parse_note_doc(json: &str) -> String {
    contract_result(doc::NoteDoc::from_json(json).map(|doc| doc.to_json()))
}

/// `DocNodeSchema.safeParse(JSON.parse(json))`, as `parseNoteDoc` reports it.
#[wasm_bindgen(js_name = parseDocNode)]
pub fn parse_doc_node(json: &str) -> String {
    contract_result(
        doc::DocNode::from_json(json)
            .map(|node| serde_json::to_string(&node).expect("a node always serialises")),
    )
}

fn note_doc(json: &str) -> Result<doc::NoteDoc, JsError> {
    doc::NoteDoc::from_json(json).map_err(|error| JsError::new(&error.to_string()))
}

#[wasm_bindgen(js_name = flattenDoc)]
pub fn flatten_doc(json: &str) -> Result<String, JsError> {
    Ok(doc_text::flatten_doc(&note_doc(json)?))
}

#[wasm_bindgen(js_name = deriveTitle)]
pub fn derive_title(json: &str, fallback: &str) -> Result<String, JsError> {
    Ok(doc_text::derive_title(&note_doc(json)?, fallback))
}

/// `[words, characters, readingMinutes]`.
#[wasm_bindgen(js_name = docStats)]
pub fn doc_stats(json: &str) -> Result<Vec<u32>, JsError> {
    let stats = doc_text::doc_stats(&note_doc(json)?);
    Ok(vec![
        stats.words as u32,
        stats.characters as u32,
        stats.reading_minutes as u32,
    ])
}

#[wasm_bindgen(js_name = docHasFeature)]
pub fn doc_has_feature(json: &str, feature: &str) -> Result<bool, JsError> {
    let feature = doc_text::DocFeature::parse(feature)
        .ok_or_else(|| JsError::new(&format!("unknown feature {feature}")))?;
    Ok(doc_text::doc_has_feature(&note_doc(json)?, feature))
}

#[wasm_bindgen(js_name = searchFold)]
pub fn search_fold(value: &str) -> String {
    fold::search_fold(value)
}

#[wasm_bindgen(js_name = foldKey)]
pub fn fold_key(value: &str) -> String {
    vocabulary::fold_key(value)
}

#[wasm_bindgen(js_name = normalizeTerm)]
pub fn normalize_term(value: &str) -> String {
    vocabulary::normalize_term(value)
}

#[wasm_bindgen(js_name = wordsIn)]
pub fn words_in(text: &str) -> Vec<String> {
    vocabulary::words_in(text)
}

#[wasm_bindgen(js_name = wordAtEnd)]
pub fn word_at_end(text: &str) -> String {
    vocabulary::word_at_end(text).to_owned()
}

#[wasm_bindgen(js_name = isLowerCase)]
pub fn is_lower_case(value: &str) -> bool {
    vocabulary::is_lower_case(value)
}

#[wasm_bindgen(js_name = adaptCase)]
pub fn adapt_case(term: &str, typed: &str) -> String {
    vocabulary::adapt_case(term, typed)
}

/// True when `character` is one code point of a vocabulary word.
#[wasm_bindgen(js_name = isVocabularyWordCharacter)]
pub fn is_vocabulary_word_character(character: &str) -> bool {
    let mut chars = character.chars();
    matches!((chars.next(), chars.next()), (Some(c), None) if vocabulary::is_vocabulary_word_character(c))
}

#[wasm_bindgen(js_name = mentionKey)]
pub fn mention_key(title: &str) -> String {
    mentions::mention_key(title)
}

#[wasm_bindgen(js_name = isMentionableTitle)]
pub fn is_mentionable_title(title: &str) -> bool {
    mentions::is_mentionable_title(title)
}

/// `[start, end]` in UTF-16 code units, or `undefined`.
#[wasm_bindgen(js_name = findMention)]
pub fn find_mention(text: &str, title: &str) -> Option<Vec<u32>> {
    let found = mentions::find_mention(text, title)?;
    Some(vec![
        unicode::utf16_offset(text, found.start) as u32,
        unicode::utf16_offset(text, found.end) as u32,
    ])
}

/// `start` is a UTF-16 offset, as `findMention` returns it.
#[wasm_bindgen(js_name = mentionSnippet)]
pub fn mention_snippet(text: &str, start: u32) -> String {
    let byte = unicode::byte_offset(text, start as usize).unwrap_or(text.len());
    mentions::mention_snippet(text, byte)
}

/// Many titles, one automaton: the in-memory adapter's graph scans every live
/// note once instead of once per title.
#[wasm_bindgen]
pub struct MentionIndex {
    index: Option<mentions::TitleIndex<u32>>,
}

#[wasm_bindgen]
impl MentionIndex {
    /// Titles in priority order: a duplicate belongs to its first holder.
    #[wasm_bindgen(constructor)]
    pub fn new(titles: Vec<String>) -> MentionIndex {
        let index = mentions::TitleIndex::build(
            titles
                .into_iter()
                .enumerate()
                .map(|(i, title)| (i as u32, title)),
        );
        MentionIndex { index }
    }

    /// The positions (in the constructor's list) of every title `text`
    /// mentions, once each.
    #[wasm_bindgen(js_name = mentionsIn)]
    pub fn mentions_in(&self, text: &str) -> Vec<u32> {
        let Some(index) = &self.index else {
            return Vec::new();
        };
        let folded = mentions::FoldedText::new(text);
        index
            .mentions_in(&folded)
            .into_iter()
            .map(|(t, _)| *t)
            .collect()
    }
}

/// `markdownToDoc`, as the document's JSON. `resolve`, in the Obsidian
/// dialect, is called with each link's target and returns
/// `{ title, noteId }`; a throw or a malformed answer is an error.
#[wasm_bindgen(js_name = markdownToDoc)]
pub fn markdown_to_doc(
    source: &str,
    obsidian: bool,
    resolve: Option<js_sys::Function>,
) -> Result<String, JsError> {
    let dialect = if obsidian {
        markdown::WikiDialect::Obsidian
    } else {
        markdown::WikiDialect::NotaBene
    };
    let mut failure: Option<String> = None;
    let mut call = |target: &str| -> markdown::ResolvedLink {
        let fallback = markdown::ResolvedLink {
            title: target.to_owned(),
            note_id: None,
        };
        if failure.is_some() {
            return fallback;
        }
        let Some(function) = resolve.as_ref() else {
            return fallback;
        };
        let answer = match function.call1(&JsValue::NULL, &JsValue::from_str(target)) {
            Ok(answer) => answer,
            Err(error) => {
                failure = Some(error.as_string().unwrap_or_else(|| "resolveWikiLink threw".into()));
                return fallback;
            }
        };
        let field = |name: &str| js_sys::Reflect::get(&answer, &JsValue::from_str(name)).ok();
        let title = field("title").and_then(|value| value.as_string());
        let note_id = field("noteId").and_then(|value| value.as_string());
        match title {
            Some(title) => markdown::ResolvedLink { title, note_id },
            None => {
                failure = Some("resolveWikiLink returned no title".into());
                fallback
            }
        }
    };
    let doc = if resolve.is_some() {
        markdown::markdown_to_doc(source, dialect, Some(&mut call))
    } else {
        markdown::markdown_to_doc(source, dialect, None)
    };
    match failure {
        Some(message) => Err(JsError::new(&message)),
        None => Ok(doc.to_json()),
    }
}

/// `docToMarkdown` over a document's JSON.
#[wasm_bindgen(js_name = docToMarkdown)]
pub fn doc_to_markdown(json: &str) -> Result<String, JsError> {
    Ok(markdown::doc_to_markdown(&note_doc(json)?))
}
