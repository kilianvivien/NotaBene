//! `list_annotations` and `read_attachment`: a note's attached documents.
//!
//! An attachment is looked up through the note that owns it, which is what
//! the scope check sees, so the two cannot disagree. Text comes from the same
//! document helper import uses, never a second parser.
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};

use notabene_core::unicode::{byte_offset, utf16_len};
use serde_json::{json, Value};

use super::{failure, not_found, storage_error, Reader};
use crate::db::{assets, Store};
use crate::document_import::{convert_stored, DocumentJobs};
use crate::mcp::tools::ReadAttachmentParams;

/// An agent pages through a long PDF one call at a time, and converting
/// eighty pages again for every page of it is the slow part.
const CACHED_DOCUMENTS: usize = 6;

/// An asset id and the file name it was attached under.
type DocumentKey = (String, String);
/// Converted text, most recently read last.
type DocumentCache = Arc<Mutex<VecDeque<(DocumentKey, Arc<str>)>>>;

/// What `read_attachment` needs beyond the store.
#[derive(Clone)]
pub(crate) struct Documents {
    pub assets: PathBuf,
    pub jobs: DocumentJobs,
    /// Text by asset and file name, most recently read last. An asset is
    /// content-addressed and immutable, so an entry cannot go stale; the name
    /// is in the key because it decides which reader converts the bytes.
    cache: DocumentCache,
}

impl Documents {
    pub fn new(assets: PathBuf, jobs: DocumentJobs) -> Self {
        Self {
            assets,
            jobs,
            cache: Default::default(),
        }
    }

    fn cached(&self, key: &DocumentKey) -> Option<Arc<str>> {
        let mut cache = self.cache.lock().ok()?;
        let index = cache.iter().position(|(entry, _)| entry == key)?;
        let entry = cache.remove(index)?;
        let text = entry.1.clone();
        cache.push_back(entry);
        Some(text)
    }

    fn keep(&self, key: DocumentKey, text: Arc<str>) {
        if let Ok(mut cache) = self.cache.lock() {
            cache.retain(|(entry, _)| *entry != key);
            cache.push_back((key, text));
            while cache.len() > CACHED_DOCUMENTS {
                cache.pop_front();
            }
        }
    }
}

pub(super) fn annotations(store: &Store, note_id: &str) -> Result<Value, Value> {
    let attachments = assets::note_attachments(store, note_id)
        .map_err(storage_error)?
        .ok_or_else(|| not_found(format!("no note {note_id}")))?;
    Ok(Value::Array(
        attachments
            .into_iter()
            .map(|attachment| {
                let mut marks = attachment.annotations;
                marks.sort_by(|a, b| a.page.cmp(&b.page).then(a.created_at.cmp(&b.created_at)));
                json!({
                    "attachmentId": attachment.id, "name": attachment.name, "url": attachment.url,
                    "annotations": marks.into_iter().map(|mark| json!({
                        "page": mark.page, "text": mark.text, "comment": mark.comment,
                        "color": mark.color,
                        // Made in NotaBene, or read from the file: Preview, an iPad.
                        "origin": mark.origin,
                    })).collect::<Vec<_>>(),
                })
            })
            .collect(),
    ))
}

pub(super) async fn read(reader: &Reader, params: ReadAttachmentParams) -> Result<Value, Value> {
    let store = reader.store.clone();
    let (note_id, attachment_id) = (params.note_id.clone(), params.attachment_id.clone());
    let attachment = tokio::task::spawn_blocking(move || {
        let attachments = assets::note_attachments(&store, &note_id)
            .map_err(storage_error)?
            .ok_or_else(|| not_found(format!("no note {note_id}")))?;
        attachments
            .into_iter()
            .find(|entry| entry.id == attachment_id)
            .ok_or_else(|| not_found(format!("no attachment {attachment_id} on this note")))
    })
    .await
    .map_err(|_| failure("internal_error", "Native read failed"))??;

    let documents = reader.documents.as_ref().ok_or_else(|| {
        extraction_failure("parser_unavailable:the document reader is not available here")
    })?;
    let key = (attachment.asset_id.clone(), attachment.name.clone());
    let text = match documents.cached(&key) {
        Some(text) => text,
        None => {
            let path = crate::commands::sharded_asset_path(&documents.assets, &attachment.asset_id)
                .map_err(|error| extraction_failure(&format!("read_failed:{error}")))?;
            // The webview's handler asks the asset store for the bytes, and
            // a file gone from disk is `attachment_missing` there too.
            if !path.is_file() {
                return Err(not_found("attachment_missing".into()));
            }
            let converted = convert_stored(&documents.jobs, path, attachment.name.clone())
                .await
                .map_err(|message| extraction_failure(&message))?;
            let text: Arc<str> = without_imported_images(&converted.markdown).into();
            documents.keep(key, text.clone());
            text
        }
    };

    let offset = params.offset.unwrap_or(0) as usize;
    let max_chars = params.max_chars.unwrap_or(20_000) as usize;
    let total = utf16_len(&text);
    let (start, end) = page(&text, offset, max_chars);
    let end_units = utf16_len(&text[..end]);
    Ok(json!({
        "attachmentId": attachment.id, "name": attachment.name, "totalChars": total,
        "offset": offset, "text": &text[start..end],
        "nextOffset": (end_units < total).then_some(end_units),
    }))
}

/// Byte bounds of `max` UTF-16 units from `offset`, as the webview's
/// `slice` counts them. A bound inside a surrogate pair moves to before it,
/// so a page never carries half a character and the next one starts on it.
fn page(text: &str, offset: usize, max: usize) -> (usize, usize) {
    let start = byte_offset(text, offset).unwrap_or(text.len());
    let start_units = utf16_len(&text[..start]);
    let end = byte_offset(text, start_units + max).unwrap_or(text.len());
    (start, end)
}

/// Imported images arrive as `nb-import-asset:` placeholders that mean
/// nothing outside an import; to a reader they are noise.
fn without_imported_images(markdown: &str) -> String {
    static IMAGE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"!\[[^\]]*\]\(nb-import-asset:[^)]*\)\n?").expect("a valid pattern")
    });
    IMAGE.replace_all(markdown, "").into_owned()
}

/// `extractionFailure` in `importCommands.ts`, then the tool's own wording
/// for a scanned document.
fn extraction_failure(message: &str) -> Value {
    static OCR: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"ocr_required:\[([0-9,]*)\]/([0-9]+):").expect("a valid pattern")
    });
    // A scanned PDF has no text until the student runs recognition, which is
    // a choice about their time and their machine the agent cannot make.
    let scanned = |details: Value| {
        json!({
            "code":"not_supported", "recoverable":false, "details":details,
            "message":"this document is scanned; the student must import it with text recognition before it can be read",
        })
    };
    if let Some(found) = OCR.captures(message) {
        let pages: Vec<u64> = found[1]
            .split(',')
            .filter_map(|page| page.parse().ok())
            .filter(|page| *page > 0)
            .collect();
        let count: Option<u64> = found[2].parse().ok();
        return scanned(json!({"pages": pages, "pageCount": count}));
    }
    if message.contains("ocr_required:") {
        return scanned(json!(message));
    }
    if message.starts_with("cancelled:") {
        return json!({"code":"invalid_input", "message":"cancelled", "recoverable":true});
    }
    for code in [
        "parser_crashed",
        "parser_timeout",
        "parser_unavailable",
        "unsupported_format",
        "encrypted",
        "too_large",
        "missing_part",
        "malformed",
    ] {
        if message.contains(&format!("{code}:")) {
            let unsupported = code == "unsupported_format";
            return json!({
                "code": if unsupported { "not_supported" } else { "invalid_input" },
                "message": code, "details": message, "recoverable": !unsupported,
            });
        }
    }
    json!({"code":"invalid_input", "message":"conversion_failed", "details":message, "recoverable":true})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_count_utf16_and_never_split_a_character() {
        let text = "ab🧪cd";
        assert_eq!(utf16_len(text), 6);
        assert_eq!(page(text, 0, 2), (0, 2));
        // Two units from 1 ends inside the pair: the page stops before it.
        let (start, end) = page(text, 1, 2);
        assert_eq!(&text[start..end], "b");
        let (start, end) = page(text, 2, 2);
        assert_eq!(&text[start..end], "🧪");
        assert_eq!(page(text, 40, 2), (text.len(), text.len()));
    }

    #[test]
    fn imported_image_placeholders_are_removed() {
        assert_eq!(
            without_imported_images("A\n![fig](nb-import-asset:1)\nB ![x](asset:2)"),
            "A\nB ![x](asset:2)"
        );
    }

    #[test]
    fn helper_failures_keep_their_codes() {
        let scanned = extraction_failure("ocr_required:[1,5]/12:pages 1, 5 of 12 need OCR");
        assert_eq!(scanned["code"], "not_supported");
        assert_eq!(scanned["details"], json!({"pages":[1,5], "pageCount":12}));
        let crashed = extraction_failure("parser_crashed:signal 11");
        assert_eq!(
            crashed,
            json!({"code":"invalid_input", "message":"parser_crashed",
                "details":"parser_crashed:signal 11", "recoverable":true})
        );
        assert_eq!(
            extraction_failure("unsupported_format:.xyz")["code"],
            "not_supported"
        );
        assert_eq!(
            extraction_failure("read_failed:gone")["message"],
            "conversion_failed"
        );
    }
}
