//! What crosses the pipe between the app and `notabene-docparse`.
//!
//! One request per process. The app writes a single JSON header line to the
//! helper's stdin, then exactly `length` raw document bytes, then closes it.
//! The helper answers with one JSON line on stdout and exits 0. Anything else
//! -- a signal, a non-zero status, a line that does not parse -- is a crash,
//! and the supervisor names it as one.
//!
//! The bytes travel by pipe on purpose: the helper never opens a path, so no
//! path the webview chose can reach a parser, and nothing is left on disk.

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// The largest document the app will hand to a parser. The webview has
/// already carried it across IPC as base64, so this is a backstop rather than
/// the first bound -- but it is the one that keeps the helper's own memory in
/// proportion to something we chose.
pub const MAX_INPUT_BYTES: u64 = 256 * 1024 * 1024;

/// The header line: a filename and, after OCR, every recognised page's text.
/// A 500-page scan of dense text is a few megabytes.
pub const MAX_HEADER_BYTES: usize = 16 * 1024 * 1024;

/// The longest filename passed along. It only names the note and picks a
/// format by extension; the helper never opens it.
pub const MAX_FILENAME_BYTES: usize = 1024;

/// The answer's ceiling. Images are capped at 64 MiB in total inside the
/// helper (`MAX_ASSET_TOTAL_BYTES`), which is ~86 MiB as base64; the rest is
/// room for Markdown. An answer larger than this is not a document we meant to
/// produce, and reading it would put the app's memory at the parser's mercy.
pub const MAX_OUTPUT_BYTES: usize = 160 * 1024 * 1024;

/// How long the app waits for one conversion before killing the helper.
pub const CONVERSION_TIMEOUT: Duration = Duration::from_secs(300);

/// The helper's own deadline, a little past the app's. It only matters when
/// the app is gone without having killed it (a crash, a force quit): the
/// helper must not outlive it parsing forever.
pub const HELPER_DEADLINE: Duration = Duration::from_secs(330);

/// Pages one `pdfPageText` request may name. A deck the student is reviewing
/// against has tens; this is a bound, not a budget.
pub const MAX_TEXT_PAGES: usize = 5_000;

/// Recognised text for one page, on its way back to the PDF assembler.
///
/// `page` is 1-indexed, matching how `ConvertError::NeedsOcr` names pages.
/// The conversion to pdf-inspector's 0-indexed pages happens once, in the
/// helper, rather than at every boundary that touches a page number.
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct OcrPageText {
    pub page: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    /// `document_import_bytes`.
    Convert { filename: String, length: u64 },
    /// `document_import_pdf_ocr`: a PDF whose scanned pages have been read.
    #[serde(rename_all = "camelCase")]
    ConvertPdfWithOcr {
        filename: String,
        length: u64,
        pages: Vec<OcrPageText>,
    },
    /// `document_pdf_page_text`: the text of some pages of a PDF, 1-indexed.
    #[serde(rename_all = "camelCase")]
    PdfPageText { length: u64, pages: Vec<u32> },
}

/// One page's text, as pdf.js gave it to the review before 1.8: the page's
/// text runs in reading order, joined by spaces, whitespace collapsed.
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PageText {
    /// 1-indexed.
    pub page: u32,
    pub text: String,
}

impl Request {
    pub fn length(&self) -> u64 {
        match self {
            Request::Convert { length, .. }
            | Request::ConvertPdfWithOcr { length, .. }
            | Request::PdfPageText { length, .. } => *length,
        }
    }

    pub fn filename(&self) -> &str {
        match self {
            Request::Convert { filename, .. } | Request::ConvertPdfWithOcr { filename, .. } => {
                filename
            }
            Request::PdfPageText { .. } => "",
        }
    }

    /// The bounds both ends hold a request to. The app checks before it
    /// spawns anything; the helper checks again, because it cannot know the
    /// header came from the app.
    pub fn check(&self) -> Result<(), String> {
        if self.length() > MAX_INPUT_BYTES {
            return Err(format!(
                "too_large:the document is larger than {} MB",
                MAX_INPUT_BYTES / (1024 * 1024)
            ));
        }
        if self.filename().len() > MAX_FILENAME_BYTES {
            return Err("read_failed:the file name is too long".into());
        }
        if let Request::PdfPageText { pages, .. } = self {
            if pages.len() > MAX_TEXT_PAGES || pages.contains(&0) {
                return Err("read_failed:the page list is not one NotaBene asks for".into());
            }
        }
        Ok(())
    }
}

/// The helper's one line of output. `Err` carries the `code:message` string
/// the webview already parses (`src/lib/commands/importCommands.ts`).
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Response {
    Ok(ImportedDocument),
    /// The answer to `PdfPageText`, and only to it.
    Pages(Vec<PageText>),
    Err(String),
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDocument {
    pub source: ImportedSource,
    pub markdown: String,
    pub assets: Vec<ImportedAsset>,
    pub metadata: ImportedMetadata,
    pub diagnostics: ImportDiagnostics,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ImportedSource {
    pub filename: String,
    pub format: String,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ImportedAsset {
    pub id: String,
    pub name: String,
    pub mime: String,
    /// Base64.
    pub data: String,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ImportedMetadata {
    pub title: String,
}

/// What the conversion could not carry, as a code and a count.
///
/// Not a sentence: a message built here could only ever be in one language,
/// and every user-facing string has to exist in both. The webview renders
/// these as `import.warning.<code>` with the count.
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ImportWarning {
    pub code: String,
    pub count: u32,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportDiagnostics {
    pub parser: String,
    pub warnings: Vec<ImportWarning>,
    pub requires_ocr: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_header_is_one_line_of_camel_case_json() {
        let header = serde_json::to_string(&Request::ConvertPdfWithOcr {
            filename: "scan.pdf".into(),
            length: 12,
            pages: vec![OcrPageText {
                page: 2,
                text: "a\nb".into(),
            }],
        })
        .unwrap();
        assert!(!header.contains('\n'), "{header}");
        assert!(header.contains("\"op\":\"convertPdfWithOcr\""), "{header}");
    }

    #[test]
    fn a_page_text_request_names_pages_from_one_and_within_the_bound() {
        let header = serde_json::to_string(&Request::PdfPageText {
            length: 3,
            pages: vec![1, 4],
        })
        .unwrap();
        assert_eq!(header, r#"{"op":"pdfPageText","length":3,"pages":[1,4]}"#);
        let zero = Request::PdfPageText {
            length: 3,
            pages: vec![0],
        };
        assert!(zero.check().unwrap_err().starts_with("read_failed:"));
        let many = Request::PdfPageText {
            length: 3,
            pages: vec![1; MAX_TEXT_PAGES + 1],
        };
        assert!(many.check().is_err());
    }

    #[test]
    fn refuses_a_document_over_the_input_bound_before_anything_runs() {
        let request = Request::Convert {
            filename: "big.pdf".into(),
            length: MAX_INPUT_BYTES + 1,
        };
        assert!(request.check().unwrap_err().starts_with("too_large:"));
        let request = Request::Convert {
            filename: "x".repeat(MAX_FILENAME_BYTES + 1),
            length: 1,
        };
        assert!(request.check().unwrap_err().starts_with("read_failed:"));
    }

    #[test]
    fn the_wire_shape_of_a_document_is_what_the_webview_parses() {
        // `ImportedDocumentSchema` in src/lib/schema/importedDocument.ts.
        let document = ImportedDocument {
            source: ImportedSource {
                filename: "a.md".into(),
                format: "markdown".into(),
            },
            markdown: "# A".into(),
            assets: vec![],
            metadata: ImportedMetadata { title: "a".into() },
            diagnostics: ImportDiagnostics {
                parser: "plain-text".into(),
                warnings: vec![ImportWarning {
                    code: "assetBudget".into(),
                    count: 1,
                }],
                requires_ocr: false,
            },
        };
        let value = serde_json::to_value(&document).unwrap();
        assert_eq!(value["diagnostics"]["requiresOcr"], false);
        assert_eq!(value["source"]["format"], "markdown");
        let line = serde_json::to_string(&Response::Ok(document)).unwrap();
        assert!(line.starts_with("{\"ok\":"), "{line}");
    }
}
