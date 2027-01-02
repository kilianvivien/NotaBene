//! The webview's binding to `notabene-core`.
//!
//! Thin on purpose: each export converts at the boundary (strings in, UTF-16
//! offsets out, JSON for anything structured) and calls the core. No rule
//! lives here. The TypeScript side reaches these only through
//! `src/lib/core/index.ts`.

use notabene_core::{
    doc, doc_text, export, fold, ics, markdown, mentions, related, search, transcript, unicode,
    vocabulary,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = coreVersion)]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[wasm_bindgen(js_name = parseSearchQuery)]
pub fn parse_search_query(input: &str) -> String {
    serde_json::to_string(&notabene_core::search::parse(input)).expect("serializable search query")
}

#[wasm_bindgen(js_name = searchWeights)]
pub fn search_weights() -> Result<String, JsError> {
    to_json(&(search::NOTE_BM25_WEIGHTS, search::TASK_BM25_WEIGHTS))
}

#[wasm_bindgen(js_name = maxRelated)]
pub fn max_related() -> usize {
    related::MAX_RELATED
}

#[wasm_bindgen(js_name = relatedKeyTerms)]
pub fn related_key_terms(title: &str, json: &str) -> Result<String, JsError> {
    to_json(&related::key_terms(
        title,
        &doc::parse_json(json).map_err(js_error)?,
    ))
}

#[wasm_bindgen(js_name = relatedExcerpt)]
pub fn related_excerpt(title: &str, json: &str) -> Result<String, JsError> {
    Ok(related::excerpt(
        title,
        &doc::parse_json(json).map_err(js_error)?,
    ))
}

#[wasm_bindgen(js_name = rankRelated)]
pub fn rank_related(
    course_id: Option<String>,
    terms: &str,
    candidates: &str,
) -> Result<String, JsError> {
    let rows: Vec<related::Candidate> =
        serde_json::from_value(doc::parse_json(candidates).map_err(js_error)?).map_err(js_error)?;
    to_json(&related::rank(
        course_id.as_deref(),
        &from_json::<Vec<_>>(terms)?,
        &rows,
    ))
}

#[wasm_bindgen(js_name = pruneRelated)]
pub fn prune_related(rows: &str, scores: &[f64]) -> Result<String, JsError> {
    to_json(&related::prune(from_json(rows)?, scores))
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
                failure = Some(
                    error
                        .as_string()
                        .unwrap_or_else(|| "resolveWikiLink threw".into()),
                );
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

/// The export's assets as the webview holds them: `{ [id]: { mime, bytes } }`.
struct JsAssets(JsValue);

impl JsAssets {
    fn entry(&self, id: &str) -> Option<JsValue> {
        js_sys::Reflect::get(&self.0, &JsValue::from_str(id))
            .ok()
            .filter(|entry| entry.is_object())
    }
}

impl export::AssetStore for JsAssets {
    fn mime(&self, id: &str) -> Option<String> {
        let entry = self.entry(id)?;
        js_sys::Reflect::get(&entry, &JsValue::from_str("mime"))
            .ok()?
            .as_string()
    }

    fn read(&self, id: &str) -> Result<Vec<u8>, String> {
        let entry = self.entry(id).ok_or("not_found:asset")?;
        let bytes = js_sys::Reflect::get(&entry, &JsValue::from_str("bytes"))
            .map_err(|_| "not_found:asset bytes")?;
        if !bytes.is_instance_of::<js_sys::Uint8Array>() {
            return Err("not_found:asset bytes".into());
        }
        Ok(js_sys::Uint8Array::from(bytes).to_vec())
    }
}

#[derive(serde::Deserialize)]
struct ExportRequest {
    options: export::ExportOptions,
    notes: Vec<export::ExportNoteInput>,
    #[serde(default)]
    courses: Vec<export::ExportCourse>,
    #[serde(default)]
    tags: Vec<export::ExportTag>,
}

/// `{ name, files: [{ path, bytes } | { path, assetId }] }`: the selection's
/// files before packaging, and what the save panel should suggest.
/// `new URL(value).protocol` without its colon: the same parser the
/// TypeScript export used, and no URL tables in the bundle.
fn browser_url_scheme(value: &str) -> Option<String> {
    let constructor: js_sys::Function =
        js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("URL"))
            .ok()?
            .dyn_into()
            .ok()?;
    let url =
        js_sys::Reflect::construct(&constructor, &js_sys::Array::of1(&JsValue::from_str(value)))
            .ok()?;
    let protocol = js_sys::Reflect::get(&url, &JsValue::from_str("protocol"))
        .ok()?
        .as_string()?;
    Some(protocol.trim_end_matches(':').to_owned())
}

#[wasm_bindgen(js_name = exportFiles)]
pub fn export_files(request: &str, assets: JsValue) -> Result<JsValue, JsError> {
    export::html::set_url_scheme(browser_url_scheme);
    // Through the core's parser: a document may nest past serde_json's
    // default limit, and the contract's own bound is what applies.
    let request = doc::parse_json(request).map_err(|error| JsError::new(&error.to_string()))?;
    let request: ExportRequest =
        serde_json::from_value(request).map_err(|error| JsError::new(&error.to_string()))?;
    let notes = request
        .notes
        .into_iter()
        .map(export::ExportNoteInput::into_note)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| JsError::new(&error))?;
    let files = export::export_notes(
        &request.options,
        &notes,
        &request.courses,
        &request.tags,
        &JsAssets(assets),
    )
    .map_err(|error| JsError::new(&error))?
    .into_vec();
    let name = export::suggested_name(&files, &notes);
    let out = js_sys::Array::new();
    for file in files {
        let entry = js_sys::Object::new();
        let set = |key: &str, value: &JsValue| {
            js_sys::Reflect::set(&entry, &JsValue::from_str(key), value)
        };
        set("path", &JsValue::from_str(&file.path)).map_err(|_| JsError::new("export"))?;
        match file.contents {
            export::FileContents::Bytes(bytes) => {
                set("bytes", &js_sys::Uint8Array::from(bytes.as_slice()).into())
            }
            export::FileContents::Asset(id) => set("assetId", &JsValue::from_str(&id)),
        }
        .map_err(|_| JsError::new("export"))?;
        out.push(&entry);
    }
    let result = js_sys::Object::new();
    js_sys::Reflect::set(
        &result,
        &JsValue::from_str("name"),
        &JsValue::from_str(&name),
    )
    .map_err(|_| JsError::new("export"))?;
    js_sys::Reflect::set(&result, &JsValue::from_str("files"), &out)
        .map_err(|_| JsError::new("export"))?;
    Ok(result.into())
}

#[wasm_bindgen(js_name = deckToAnkiTsv)]
pub fn deck_to_anki_tsv(deck: &str, options: &str) -> Result<String, JsError> {
    let deck: export::anki::Deck =
        serde_json::from_str(deck).map_err(|error| JsError::new(&error.to_string()))?;
    let options: export::anki::AnkiOptions =
        serde_json::from_str(options).map_err(|error| JsError::new(&error.to_string()))?;
    Ok(export::anki::deck_to_anki_tsv(&deck, &options))
}

#[wasm_bindgen(js_name = ankiFileName)]
pub fn anki_file_name(deck: &str) -> Result<String, JsError> {
    let deck: export::anki::Deck =
        serde_json::from_str(deck).map_err(|error| JsError::new(&error.to_string()))?;
    Ok(export::anki::anki_file_name(&deck))
}

// Importing ------------------------------------------------------------------

use notabene_core::sources;

fn js_error(error: impl std::fmt::Display) -> JsError {
    JsError::new(&error.to_string())
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<String, JsError> {
    serde_json::to_string(value).map_err(js_error)
}

/// A JavaScript callback that answers with a string or nothing. A throw is
/// kept and reported once the core is done, as `markdownToDoc` does.
struct Callback<'a> {
    function: &'a js_sys::Function,
    failure: &'a mut Option<String>,
}

impl Callback<'_> {
    fn call(&mut self, args: &[&str]) -> Option<String> {
        if self.failure.is_some() {
            return None;
        }
        let array = js_sys::Array::new();
        for arg in args {
            array.push(&JsValue::from_str(arg));
        }
        match self.function.apply(&JsValue::NULL, &array) {
            Ok(answer) => answer.as_string(),
            Err(error) => {
                *self.failure = Some(error.as_string().unwrap_or_else(|| "callback threw".into()));
                None
            }
        }
    }
}

fn js_compare(function: &js_sys::Function) -> impl Fn(&str, &str) -> std::cmp::Ordering + '_ {
    move |a, b| {
        let answer = function
            .call2(&JsValue::NULL, &JsValue::from_str(a), &JsValue::from_str(b))
            .ok()
            .and_then(|value| value.as_f64())
            .unwrap_or(0.0);
        answer
            .partial_cmp(&0.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    }
}

fn flavour(name: &str) -> Result<sources::note::Flavour, JsError> {
    sources::note::Flavour::parse(name)
        .ok_or_else(|| JsError::new(&format!("unknown flavour {name}")))
}

/// `parseFrontmatter`, as `{ data, body, unsupported }`.
#[wasm_bindgen(js_name = parseFrontmatter)]
pub fn parse_frontmatter(markdown: &str) -> Result<String, JsError> {
    to_json(&sources::frontmatter::parse_frontmatter(markdown))
}

struct JsResolvers<'a> {
    attachment: Callback<'a>,
    note_link: Callback<'a>,
    host: Callback<'a>,
}

impl sources::note::Resolvers for JsResolvers<'_> {
    fn attachment(&mut self, href: &str) -> Option<String> {
        self.attachment.call(&[href])
    }
    fn note_link(&mut self, href: &str) -> Option<String> {
        self.note_link.call(&[href])
    }
    fn host(&mut self, url: &str) -> Option<String> {
        self.host.call(&[url])
    }
}

/// One Markdown file to a source note, as JSON. The resolvers answer with a
/// string or `null`.
#[wasm_bindgen(js_name = convertMarkdownNote)]
pub fn convert_markdown_note(
    text: &str,
    flavour_name: &str,
    title: &str,
    resolve_attachment: &js_sys::Function,
    resolve_note_link: &js_sys::Function,
    host: &js_sys::Function,
) -> Result<String, JsError> {
    let (mut a, mut b, mut c) = (None, None, None);
    let note = {
        let mut resolvers = JsResolvers {
            attachment: Callback {
                function: resolve_attachment,
                failure: &mut a,
            },
            note_link: Callback {
                function: resolve_note_link,
                failure: &mut b,
            },
            host: Callback {
                function: host,
                failure: &mut c,
            },
        };
        sources::note::convert_markdown_note(
            sources::note::ConvertInput {
                text,
                flavour: flavour(flavour_name)?,
                title,
            },
            &mut resolvers,
        )
    };
    if let Some(failure) = a.or(b).or(c) {
        return Err(JsError::new(&failure));
    }
    to_json(&note)
}

struct JsFolderReader<'a> {
    texts: JsValue,
    host: Callback<'a>,
}

impl sources::folder::FolderReader for JsFolderReader<'_> {
    fn text(&mut self, path: &str) -> Result<String, String> {
        js_sys::Reflect::get(&self.texts, &JsValue::from_str(path))
            .ok()
            .and_then(|value| value.as_string())
            .ok_or_else(|| format!("not_found:{path}"))
    }
    fn progress(&mut self, _done: usize, _total: usize) -> Result<(), String> {
        Ok(())
    }
    fn host(&mut self, url: &str) -> Option<String> {
        self.host.call(&[url])
    }
}

/// The folder reader over files already in memory: `files` is the
/// manifest's JSON, `texts` maps each note's path to its text.
#[wasm_bindgen(js_name = readFolder)]
pub fn read_folder(
    flavour_name: &str,
    files: &str,
    texts: JsValue,
    compare: &js_sys::Function,
    host: &js_sys::Function,
) -> Result<String, JsError> {
    let files: Vec<sources::folder::FolderFile> = serde_json::from_str(files).map_err(js_error)?;
    let compare = js_compare(compare);
    let mut failure = None;
    let scan = {
        let mut reader = JsFolderReader {
            texts,
            host: Callback {
                function: host,
                failure: &mut failure,
            },
        };
        sources::folder::read_folder(flavour(flavour_name)?, &files, &compare, &mut reader)
            .map_err(|error| JsError::new(&error))?
    };
    if let Some(failure) = failure {
        return Err(JsError::new(&failure));
    }
    to_json(&scan)
}

/// `planSourceImport` over the scan's and the library's JSON.
#[wasm_bindgen(js_name = planSourceImport)]
pub fn plan_source_import(
    scan: &str,
    context: &str,
    new_id: &js_sys::Function,
    compare: &js_sys::Function,
) -> Result<String, JsError> {
    let scan: sources::plan::PlanScan = serde_json::from_str(scan).map_err(js_error)?;
    let context: sources::plan::PlanContext = serde_json::from_str(context).map_err(js_error)?;
    let compare = js_compare(compare);
    let mut failure = None;
    let plan = {
        let mut callback = Callback {
            function: new_id,
            failure: &mut failure,
        };
        let mut mint = || callback.call(&[]).unwrap_or_default();
        sources::plan::plan_source_import(&scan, &context, &mut mint, &compare)
    };
    if let Some(failure) = failure {
        return Err(JsError::new(&failure));
    }
    to_json(&plan)
}

// Calendars --------------------------------------------------------------------

fn to_json_string<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).expect("calendar values always serialise")
}

fn from_json<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, JsError> {
    serde_json::from_str(json).map_err(|error| JsError::new(&error.to_string()))
}

/// `[PARAGRAPH_PAUSE_MS, PARAGRAPH_TARGET_MS, REVIEW_CONFIDENCE]`.
#[wasm_bindgen(js_name = transcriptConstants)]
pub fn transcript_constants() -> Vec<f64> {
    vec![
        transcript::PARAGRAPH_PAUSE_MS,
        transcript::PARAGRAPH_TARGET_MS,
        transcript::REVIEW_CONFIDENCE,
    ]
}

/// `WindowTranscript[]` in, `TranscriptSegment[]` out, as JSON.
#[wasm_bindgen(js_name = stitchWindows)]
pub fn stitch_windows(windows: &str) -> Result<String, JsError> {
    let windows: Vec<transcript::WindowTranscript> = from_json(windows)?;
    to_json(&transcript::stitch_windows(&windows))
}

/// `TranscriptSegment[]` in, `TranscriptParagraph[]` out, as JSON.
#[wasm_bindgen(js_name = groupParagraphs)]
pub fn group_paragraphs(segments: &str) -> Result<String, JsError> {
    let segments: Vec<transcript::TranscriptSegment> = from_json(segments)?;
    to_json(&transcript::group_paragraphs(&segments))
}

/// `TranscriptParagraph[]` in, `{ blocks, passages }` out, as JSON.
#[wasm_bindgen(js_name = transcriptBlocks)]
pub fn transcript_blocks(paragraphs: &str, recording_id: &str) -> Result<String, JsError> {
    let paragraphs: Vec<transcript::TranscriptParagraph> = from_json(paragraphs)?;
    let (blocks, passages) = transcript::transcript_blocks(&paragraphs, recording_id);
    Ok(serde_json::json!({ "blocks": blocks, "passages": passages }).to_string())
}

/// `{ ok: true, value: { events, skipped } }` or `{ ok: false, refusal }`.
#[wasm_bindgen(js_name = icsRead)]
pub fn ics_read(text: &str) -> String {
    match ics::parse_ics(text) {
        Ok(read) => format!(r#"{{"ok":true,"value":{}}}"#, to_json_string(&read)),
        Err(refusal) => format!(r#"{{"ok":false,"refusal":{}}}"#, to_json_string(&refusal)),
    }
}

/// One date or date-time as written, or `null`.
#[wasm_bindgen(js_name = icsDate)]
pub fn ics_date(value: &str, value_param: Option<String>, tzid: Option<String>) -> String {
    to_json_string(&ics::parse_ics_date(
        value,
        value_param.as_deref(),
        tzid.as_deref(),
    ))
}

#[wasm_bindgen(js_name = icsDuration)]
pub fn ics_duration(value: &str) -> Option<f64> {
    ics::parse_ics_duration(value)
}

#[wasm_bindgen(js_name = icsUnescape)]
pub fn ics_unescape(value: &str) -> String {
    ics::unescape_text(value)
}

#[wasm_bindgen(js_name = icsMapRrule)]
pub fn ics_map_rrule(rrule: &str) -> String {
    to_json_string(&ics::map_rrule(rrule))
}

/// Each event as `{ meeting }` or `{ skip }`, in order.
#[wasm_bindgen(js_name = icsTimetableSessions)]
pub fn ics_timetable_sessions(events: &str) -> Result<String, JsError> {
    let events: Vec<ics::SessionEvent> = from_json(events)?;
    Ok(to_json_string(&ics::read_sessions(&events)))
}

#[wasm_bindgen(js_name = icsEscape)]
pub fn ics_escape(value: &str) -> String {
    ics::escape_text(value)
}

#[wasm_bindgen(js_name = icsFoldLine)]
pub fn ics_fold_line(line: &str) -> String {
    ics::fold_line(line)
}

#[wasm_bindgen(js_name = icsDurationBefore)]
pub fn ics_duration_before(milliseconds: f64) -> String {
    ics::duration_before(milliseconds)
}

#[wasm_bindgen(js_name = icsRecurrenceToRrule)]
pub fn ics_recurrence_to_rrule(rule: &str, due_day: f64) -> Result<String, JsError> {
    Ok(ics::recurrence_to_rrule(&from_json(rule)?, due_day))
}

/// `{ ics, exported, withoutDueDate }`.
#[wasm_bindgen(js_name = icsTasks)]
pub fn ics_tasks(tasks: &str, options: &str) -> Result<String, JsError> {
    let tasks: Vec<ics::CalendarTask> = from_json(tasks)?;
    Ok(to_json_string(&ics::tasks_to_ics(
        &tasks,
        &from_json(options)?,
    )))
}

/// `{ ics, exported }`.
#[wasm_bindgen(js_name = icsTimetable)]
pub fn ics_timetable(courses: &str, options: &str) -> Result<String, JsError> {
    let courses: Vec<ics::TimetableCourse> = from_json(courses)?;
    Ok(to_json_string(&ics::timetable_to_ics(
        &courses,
        &from_json(options)?,
    )))
}

use notabene_core::{
    library::{Recurrence, Task},
    task,
};

use notabene_core::note::undo::run;

#[wasm_bindgen(js_name = runWatch)]
pub fn run_watch(tool: &str, args: &str) -> Result<String, JsError> {
    let args = doc::parse_json(args).map_err(js_error)?;
    to_json(&run::Watch::new(tool, &args))
}

#[wasm_bindgen(js_name = runRecord)]
pub fn run_record(
    journal: &str,
    tool: &str,
    before: &str,
    after: &str,
    made: &str,
) -> Result<String, JsError> {
    let mut journal: run::RunJournal = from_json(journal)?;
    journal.record(
        tool,
        from_json(before)?,
        from_json(after)?,
        from_json(made)?,
    );
    to_json(&journal)
}

#[wasm_bindgen(js_name = runReads)]
pub fn run_reads(journal: &str) -> Result<String, JsError> {
    to_json(&from_json::<run::RunJournal>(journal)?.reads())
}

#[wasm_bindgen(js_name = taskBatchPlan)]
pub fn task_batch_plan(command: &str, tasks: &str, now: &str) -> Result<String, JsError> {
    let batch: notabene_core::command::TaskBatch = from_json(command)?;
    to_json(&batch.plan(from_json(tasks)?, now).map_err(js_error)?)
}

#[wasm_bindgen(js_name = taskPlan)]
pub fn task_plan(command: &str, tasks: &str, now: &str) -> Result<String, JsError> {
    let command: task::TaskCommand = serde_json::from_str(command).map_err(js_error)?;
    let tasks: Vec<Task> = serde_json::from_str(tasks).map_err(js_error)?;
    let current = tasks.iter().find(|t| t.id == command.id()).cloned();
    let parent = tasks
        .iter()
        .find(|t| Some(t.id.as_str()) == command.parent())
        .cloned();
    let children = tasks
        .into_iter()
        .filter(|t| t.parent_id.as_deref() == Some(command.id()))
        .collect();
    to_json(&command.plan(current, parent, children, now))
}

#[wasm_bindgen(js_name = nextOccurrence)]
pub fn next_occurrence(from: &str, rule: &str, now: Option<String>) -> Result<String, JsError> {
    task::occurrence(
        from,
        &serde_json::from_str(rule).map_err(js_error)?,
        now.as_deref(),
    )
    .map_err(js_error)
}

#[wasm_bindgen(js_name = anchorRecurrence)]
pub fn anchor_recurrence(rule: &str, due: Option<String>, reset: bool) -> Result<String, JsError> {
    let mut rule: Recurrence = serde_json::from_str(rule).map_err(js_error)?;
    task::anchor(&mut rule, due.as_deref(), reset);
    to_json(&rule)
}

#[wasm_bindgen(js_name = shiftReminder)]
pub fn shift_reminder(
    at: Option<String>,
    old: Option<String>,
    due: &str,
) -> Result<Option<String>, JsError> {
    task::reminder(at.as_deref(), old.as_deref(), due).map_err(js_error)
}

#[wasm_bindgen(js_name = organizationPlan)]
pub fn organization_plan(input: &str, now: &str) -> Result<String, JsError> {
    let (command, courses, sections, tags) = serde_json::from_str(input).map_err(js_error)?;
    to_json(
        &notabene_core::organization::plan(command, courses, sections, tags, now)
            .map_err(js_error)?,
    )
}

#[wasm_bindgen(js_name = editMeeting)]
pub fn edit_meeting(input: &str, weekly: Option<bool>) -> Result<String, JsError> {
    to_json(&notabene_core::organization::edit_meeting(
        serde_json::from_str(input).map_err(js_error)?,
        weekly,
    ))
}

#[wasm_bindgen(js_name = meetsOn)]
pub fn meets_on(input: &str, day: &str) -> Result<bool, JsError> {
    Ok(notabene_core::organization::meets_on(
        &serde_json::from_str(input).map_err(js_error)?,
        day,
    ))
}

#[wasm_bindgen(js_name = mergeAnnotations)]
pub fn merge_annotations(
    input: &str,
    now: &str,
    mint: &js_sys::Function,
) -> Result<String, JsError> {
    let (current, keys, foreign) = serde_json::from_str(input).map_err(js_error)?;
    let result = notabene_core::annotations::merge(current, keys, foreign, now, || {
        mint.call0(&JsValue::NULL)
            .ok()
            .and_then(|v| v.as_string())
            .ok_or_else(|| JsError::new("expected a highlight id"))
    })?;
    to_json(&result)
}

#[wasm_bindgen(js_name = editTaskLinks)]
pub fn edit_task_links(input: &str, note_id: &str, linked: bool) -> Result<String, JsError> {
    to_json(&task::edit_links(from_json(input)?, note_id, linked))
}

#[wasm_bindgen(js_name = meetingsOn)]
pub fn meetings_on(input: &str, day: &str) -> Result<String, JsError> {
    let courses: Vec<notabene_core::library::Course> = from_json(input)?;
    to_json(&notabene_core::organization::meetings_on(&courses, day))
}

#[wasm_bindgen(js_name = currentMeeting)]
pub fn current_meeting(input: &str, now: f64, lead: f64) -> Result<Option<usize>, JsError> {
    let times: Vec<(f64, f64)> = from_json(input)?;
    Ok(notabene_core::organization::current_meeting(
        &times, now, lead,
    ))
}

#[wasm_bindgen(js_name = filingPatch)]
pub fn filing_patch(command: &str, metadata: &str) -> Result<String, JsError> {
    let command: notabene_core::command::Filing = from_json(command)?;
    let (course, section, tags, archived) = from_json(metadata)?;
    to_json(&command.patch(course, section, tags, archived))
}

#[wasm_bindgen(js_name = applyRewrite)]
pub fn apply_rewrite(input: &str) -> Result<String, JsError> {
    let (doc, blocks, accepted) =
        serde_json::from_value(notabene_core::doc::parse_json(input).map_err(js_error)?)
            .map_err(js_error)?;
    to_json(&notabene_core::command::rewrite(doc, blocks, accepted).map_err(js_error)?)
}

#[wasm_bindgen(js_name = recordPlan)]
pub fn record_plan(input: &str, now: &str) -> Result<String, JsError> {
    let (command, terms, current): (notabene_core::command::RecordCommand, _, _) =
        serde_json::from_value(notabene_core::doc::parse_json(input).map_err(js_error)?)
            .map_err(js_error)?;
    to_json(&command.plan(terms, current, now).map_err(js_error)?)
}

#[wasm_bindgen]
#[derive(Default)]
pub struct PdfBackfill(notabene_core::attachments::Backfill);

#[wasm_bindgen]
impl PdfBackfill {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    pub fn request(&mut self) -> bool {
        self.0.request()
    }
    pub fn advance(&mut self, rows: Option<String>) -> Result<String, JsError> {
        let rows = rows
            .as_deref()
            .map(from_json)
            .transpose()?
            .unwrap_or_default();
        to_json(&self.0.advance(rows))
    }
}

#[wasm_bindgen(js_name = taskReminders)]
pub fn task_reminders(input: &str, now: &str, claim: bool) -> Result<String, JsError> {
    to_json(&task::reminders(from_json(input)?, now, claim))
}

#[wasm_bindgen(js_name = migrateLibrary)]
pub fn migrate_library(input: &str) -> Result<String, JsError> {
    let value = notabene_core::doc::parse_json(input).map_err(js_error)?;
    to_json(&notabene_core::backup::migrate(value).map_err(js_error)?)
}

#[wasm_bindgen(js_name = journalDecision)]
pub fn journal_decision(input: &str, discard: bool, now: &str) -> Result<String, JsError> {
    use notabene_core::note::recovery::{JournalEntry, PendingRecovery};
    let (offer, note, entry): (PendingRecovery, notabene_core::library::Note, JournalEntry) =
        serde_json::from_value(notabene_core::doc::parse_json(input).map_err(js_error)?)
            .map_err(js_error)?;
    if discard {
        return to_json(&offer.matches(&note, &entry));
    }
    to_json(&offer.plan(note, entry, now).map_err(js_error)?)
}

#[wasm_bindgen]
#[derive(Default)]
pub struct NoteUndo(notabene_core::note::undo::UndoHistory);

#[wasm_bindgen]
impl NoteUndo {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    pub fn forget(&mut self, id: &str) {
        self.0.forget(id);
    }
    pub fn clear(&mut self) {
        self.0 = Default::default();
    }
    pub fn record(
        &mut self,
        before: &str,
        after: &str,
        run: Option<String>,
        agent: Option<bool>,
    ) -> Result<(), JsError> {
        let read = |s: &str| {
            serde_json::from_value(notabene_core::doc::parse_json(s).map_err(js_error)?)
                .map_err(js_error)
        };
        self.0.record_by(
            &read(before)?,
            &read(after)?,
            run.as_deref(),
            agent.unwrap_or(false),
        );
        Ok(())
    }
    #[wasm_bindgen(js_name = undoRun)]
    pub fn undo_run(
        &mut self,
        run_id: &str,
        journal: &str,
        held: &str,
        state: &str,
        now: &str,
    ) -> Result<String, JsError> {
        // The state holds documents, which nest deeper than serde allows.
        let state =
            serde_json::from_value(doc::parse_json(state).map_err(js_error)?).map_err(js_error)?;
        to_json(
            &run::undo(
                &mut self.0,
                run_id,
                &from_json(journal)?,
                &from_json(held)?,
                state,
                now,
            )
            .map_err(js_error)?,
        )
    }
    pub fn travel(&mut self, request: &str, note: &str, now: &str) -> Result<String, JsError> {
        let note = serde_json::from_value(notabene_core::doc::parse_json(note).map_err(js_error)?)
            .map_err(js_error)?;
        to_json(
            &self
                .0
                .travel_batch(
                    serde_json::from_value(
                        notabene_core::doc::parse_json(request).map_err(js_error)?,
                    )
                    .map_err(js_error)?,
                    note,
                    now,
                )
                .map_err(js_error)?,
        )
    }
}

#[wasm_bindgen(js_name = editorSteps)]
pub fn editor_steps(
    history: &mut NoteUndo,
    change: &str,
    note: &str,
    journal: bool,
    cause: Option<String>,
    now: &str,
) -> Result<String, JsError> {
    let change: notabene_core::note::steps::EditorChange =
        serde_json::from_value(notabene_core::doc::parse_json(change).map_err(js_error)?)
            .map_err(js_error)?;
    let note = serde_json::from_value(notabene_core::doc::parse_json(note).map_err(js_error)?)
        .map_err(js_error)?;
    if journal {
        to_json(&change.journal(note, now).map_err(js_error)?)
    } else {
        to_json(
            &change
                .save(&mut history.0, note, cause, now)
                .map_err(js_error)?,
        )
    }
}

#[wasm_bindgen(js_name = noteEditPlan)]
pub fn note_edit_plan(edit: &str, note: &str, now: &str) -> Result<String, JsError> {
    let edit: notabene_core::note::NoteEdit =
        serde_json::from_value(notabene_core::doc::parse_json(edit).map_err(js_error)?)
            .map_err(js_error)?;
    let note = serde_json::from_value(notabene_core::doc::parse_json(note).map_err(js_error)?)
        .map_err(js_error)?;
    to_json(&edit.plan(note, now).map_err(js_error)?)
}

#[wasm_bindgen(js_name = buildNotes)]
pub fn build_notes(inputs: &str, now: &str) -> Result<String, JsError> {
    let inputs: Vec<notabene_core::note::NewNote> =
        serde_json::from_value(notabene_core::doc::parse_json(inputs).map_err(js_error)?)
            .map_err(js_error)?;
    let notes = inputs
        .into_iter()
        .map(|input| input.build(now))
        .collect::<Result<Vec<_>, _>>()
        .map_err(js_error)?;
    to_json(&notes)
}

#[wasm_bindgen(js_name = noteSelectionPlan)]
pub fn note_selection_plan(command: &str, rows: &str, now: &str) -> Result<String, JsError> {
    let command: notabene_core::note::NoteSelection =
        serde_json::from_str(command).map_err(js_error)?;
    let rows = serde_json::from_str(rows).map_err(js_error)?;
    to_json(&command.plan(rows, now))
}

#[wasm_bindgen(js_name = noteBatchPlan)]
pub fn note_batch_plan(command: &str, rows: &str, now: &str) -> Result<String, JsError> {
    let command: notabene_core::note::batch::NoteBatch =
        serde_json::from_value(doc::parse_json(command).map_err(js_error)?).map_err(js_error)?;
    let rows =
        serde_json::from_value(doc::parse_json(rows).map_err(js_error)?).map_err(js_error)?;
    to_json(&command.plan(rows, now))
}

#[wasm_bindgen(js_name = lectureReviewPlan)]
pub fn lecture_review_plan(
    command: &str,
    notes: &str,
    tasks: &str,
    now: &str,
) -> Result<String, JsError> {
    let command: notabene_core::review::ReviewCommand =
        serde_json::from_value(doc::parse_json(command).map_err(js_error)?).map_err(js_error)?;
    let notes =
        serde_json::from_value(doc::parse_json(notes).map_err(js_error)?).map_err(js_error)?;
    to_json(&command.plan(notes, from_json(tasks)?, now))
}

#[wasm_bindgen(js_name = agentStep)]
pub fn agent_step(input: &str) -> Result<String, JsError> {
    notabene_core::agent::step(input).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen(js_name = agentPrompt)]
pub fn agent_prompt(kind: &str, input: &str) -> Result<String, JsError> {
    let fields = serde_json::from_str(input)?;
    notabene_core::agent::prompt(kind, &fields).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen(js_name = agentSkill)]
pub fn agent_skill(id: &str, input: &str) -> Result<String, JsError> {
    let fields = serde_json::from_str(input)?;
    notabene_core::agent::skill(id, &fields).map_err(|e| JsError::new(&e))
}

#[wasm_bindgen(js_name = agentAdvice)]
pub fn agent_advice(code: &str, message: &str, details: &str) -> Result<Option<String>, JsError> {
    let details = serde_json::from_str(details)?;
    Ok(notabene_core::agent::advice(code, message, &details))
}

#[wasm_bindgen(js_name = agentReads)]
pub fn agent_reads() -> String {
    serde_json::to_string(notabene_core::agent::READS).unwrap()
}

#[wasm_bindgen(js_name = agentCandidates)]
pub fn agent_candidates(input: &str, tools: &str) -> Result<String, JsError> {
    let response: serde_json::Value = serde_json::from_str(input)?;
    let names: Vec<String> = serde_json::from_str(tools)?;
    to_json(&notabene_core::agent::decision::candidates(
        response, &names,
    ))
}
#[wasm_bindgen(js_name = agentPlanFlags)]
pub fn agent_plan_flags(steps: &str, complex: bool) -> Result<u8, JsError> {
    Ok(notabene_core::agent::decision::plan_flags(
        serde_json::from_str(steps)?,
        complex,
    ))
}
#[wasm_bindgen(js_name = agentSkillSteps)]
pub fn agent_skill_steps(id: &str) -> Result<String, JsError> {
    to_json(&notabene_core::agent::decision::skill_steps(id).map_err(js_error)?)
}
