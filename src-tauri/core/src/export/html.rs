//! A note as semantic HTML, and the self-contained page around it
//! (`src/lib/export/render.ts`, whose comments carry the security reasons).
//!
//! Math is the one thing not rendered here: KaTeX has no Rust counterpart, so
//! the webview renders each distinct expression and passes the markup in
//! ([`MathMarkup`]). Everything else — pictures included, read from the
//! asset store rather than carried across IPC — is written here.

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;

use super::{base64, AssetStore, ExportCourse, ExportFiles, ExportNote, FileContents, Layout};
use crate::doc::{DocNode, NoteDoc};
use crate::js::{number_to_string, string_or, to_number, truthy};

pub const EXPORT_STYLES: &str = include_str!("export.css");

const EXPORT_CSP: &str =
    "script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

/// KaTeX's MathML for each expression, inline and display, keyed by its
/// LaTeX. An expression missing from both falls back to its source, as a
/// KaTeX exception did.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct MathMarkup {
    #[serde(default)]
    pub inline: HashMap<String, String>,
    #[serde(default)]
    pub display: HashMap<String, String>,
}

/// `String(value ?? '')`, escaped for text and attributes alike.
pub fn escape_html(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            other => out.push(other),
        }
    }
    out
}

fn escape_value(value: Option<&Value>) -> String {
    escape_html(&string_or(value, ""))
}

/// Link targets an export keeps: the web, mail, its own anchors, and a PDF
/// excerpt's `notabene-pdf:` citation. `javascript:`, `file:` and `data:`
/// are dropped and the text stays.
pub fn exportable_href(value: Option<&Value>) -> Option<&str> {
    let value = value?.as_str()?;
    if crate::unicode::js_trim(value).is_empty() {
        return None;
    }
    if value.starts_with('#') || value.starts_with("notabene-pdf:") {
        return Some(value);
    }
    let scheme = url_scheme(value)?;
    matches!(scheme.as_str(), "http" | "https" | "mailto").then_some(value)
}

/// A URL's scheme as WHATWG parsing finds it, `None` if it does not parse.
pub type UrlScheme = fn(&str) -> Option<String>;

#[cfg(not(feature = "whatwg-url"))]
static URL_SCHEME: std::sync::OnceLock<UrlScheme> = std::sync::OnceLock::new();

/// Without the `url` crate, the parser a caller installs — the browser's.
#[cfg(not(feature = "whatwg-url"))]
pub fn set_url_scheme(parse: UrlScheme) {
    let _ = URL_SCHEME.set(parse);
}

#[cfg(feature = "whatwg-url")]
fn url_scheme(value: &str) -> Option<String> {
    url::Url::parse(value)
        .ok()
        .map(|url| url.scheme().to_owned())
}

/// No parser installed keeps no link: failing closed, as an unparseable
/// URL does.
#[cfg(not(feature = "whatwg-url"))]
fn url_scheme(value: &str) -> Option<String> {
    URL_SCHEME.get().and_then(|parse| parse(value))
}

/// `encodeURIComponent`.
pub fn encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn attr<'n>(node: &'n DocNode, name: &str) -> Option<&'n Value> {
    node.attrs.as_ref()?.get(name)
}

/// A footnote or endnote, numbered in document order — every node, not
/// only those the renderer reaches.
#[derive(Debug, Clone)]
pub struct NoteReference {
    pub id: String,
    pub kind: &'static str,
    pub number: u32,
    pub note: String,
}

/// `documentNoteReferences`, keyed by the node's address: the renderer finds
/// a reference by the node it is drawing, as the webview's `Map` did.
pub fn note_references(doc: &NoteDoc, id_prefix: &str) -> Vec<(usize, NoteReference)> {
    fn walk(
        node: &DocNode,
        prefix: &str,
        counts: &mut (u32, u32),
        out: &mut Vec<(usize, NoteReference)>,
    ) {
        if node.kind == "footnote" {
            let endnote = attr(node, "kind").and_then(Value::as_str) == Some("endnote");
            let number = if endnote {
                counts.1 += 1;
                counts.1
            } else {
                counts.0 += 1;
                counts.0
            };
            out.push((
                std::ptr::from_ref(node) as usize,
                NoteReference {
                    id: format!("{prefix}{}-{number}", if endnote { "en" } else { "fn" }),
                    kind: if endnote { "endnote" } else { "footnote" },
                    number,
                    note: string_or(attr(node, "note"), ""),
                },
            ));
        }
        for child in node.content.as_deref().unwrap_or_default() {
            walk(child, prefix, counts, out);
        }
    }
    let mut out = Vec::new();
    let mut counts = (0, 0);
    for node in &doc.content {
        walk(node, id_prefix, &mut counts, &mut out);
    }
    out
}

struct Html<'a> {
    assets: &'a dyn AssetStore,
    math: &'a MathMarkup,
    notes: HashMap<usize, NoteReference>,
    /// Data URLs already built, by asset id; `None` for one not found.
    urls: HashMap<String, Option<String>>,
}

impl Html<'_> {
    fn asset_url(&mut self, id: &str) -> Result<Option<String>, String> {
        if let Some(known) = self.urls.get(id) {
            return Ok(known.clone());
        }
        let url = match self.assets.mime(id) {
            Some(mime) => {
                let bytes = self.assets.read(id)?;
                let mime = if mime.is_empty() {
                    "application/octet-stream".to_owned()
                } else {
                    mime
                };
                Some(format!("data:{mime};base64,{}", base64(&bytes)))
            }
            None => None,
        };
        self.urls.insert(id.to_owned(), url.clone());
        Ok(url)
    }

    fn children(&mut self, node: &DocNode) -> Result<String, String> {
        let mut out = String::new();
        for child in node.content.as_deref().unwrap_or_default() {
            out.push_str(&self.block(child)?);
        }
        Ok(out)
    }

    fn inline_children(&mut self, node: &DocNode) -> Result<String, String> {
        let mut out = String::new();
        for child in node.content.as_deref().unwrap_or_default() {
            out.push_str(&self.inline(child)?);
        }
        Ok(out)
    }

    fn inline(&mut self, node: &DocNode) -> Result<String, String> {
        match node.kind.as_str() {
            "wikiLink" => {
                let label = attr(node, "label");
                let shown = if truthy(label) {
                    label
                } else {
                    attr(node, "title")
                };
                return Ok(format!(
                    "<span class=\"wiki-link\">{}</span>",
                    escape_value(shown)
                ));
            }
            "taskRef" => {
                return Ok(format!(
                    "<span class=\"task-ref\">☐ {}</span>",
                    escape_value(attr(node, "label"))
                ));
            }
            "footnote" => {
                let Some(reference) = self.notes.get(&(std::ptr::from_ref(node) as usize)) else {
                    return Ok(String::new());
                };
                return Ok(format!(
                    "<sup class=\"note-ref {kind}\" id=\"ref-{id}\"><a href=\"#{id}\" aria-label=\"{kind} {number}\">{number}</a></sup>",
                    kind = reference.kind,
                    id = reference.id,
                    number = reference.number
                ));
            }
            "math" => {
                let latex = string_or(attr(node, "latex"), "");
                return Ok(match self.math.inline.get(&latex) {
                    Some(markup) => markup.clone(),
                    None => format!("<code>{}</code>", escape_value(attr(node, "latex"))),
                });
            }
            "image" => return self.block(node),
            "text" => {}
            _ => return self.inline_children(node),
        }

        let mut value = escape_html(node.text.as_deref().unwrap_or_default());
        for mark in node.marks.as_deref().unwrap_or_default() {
            value = match mark.kind.as_str() {
                "bold" => format!("<strong>{value}</strong>"),
                "italic" => format!("<em>{value}</em>"),
                "strike" => format!("<s>{value}</s>"),
                "underline" => format!("<u>{value}</u>"),
                "highlight" => format!("<mark>{value}</mark>"),
                "code" => format!("<code>{value}</code>"),
                "link" => {
                    match exportable_href(mark.attrs.as_ref().and_then(|attrs| attrs.get("href"))) {
                        Some(href) => format!("<a href=\"{}\">{value}</a>", escape_html(href)),
                        None => value,
                    }
                }
                _ => value,
            };
        }
        Ok(value)
    }

    fn items(&mut self, node: &DocNode, open: &str, task: bool) -> Result<String, String> {
        let mut out = String::from(open);
        for item in node.content.as_deref().unwrap_or_default() {
            out.push_str("<li>");
            if task {
                out.push_str(if truthy(attr(item, "checked")) {
                    "☑ "
                } else {
                    "☐ "
                });
            }
            out.push_str(&self.children(item)?);
            out.push_str("</li>");
        }
        Ok(out)
    }

    fn block(&mut self, node: &DocNode) -> Result<String, String> {
        Ok(match node.kind.as_str() {
            "paragraph" => {
                let inline = self.inline_children(node)?;
                format!(
                    "<p>{}</p>",
                    if inline.is_empty() { "<br>" } else { &inline }
                )
            }
            "heading" => {
                let level = js_clamp(number_or(attr(node, "level"), 1.0), 1.0, 6.0);
                let level = number_to_string(level);
                format!("<h{level}>{}</h{level}>", self.inline_children(node)?)
            }
            "horizontalRule" => "<hr>".to_owned(),
            "blockquote" => format!("<blockquote>{}</blockquote>", self.children(node)?),
            "callout" => format!(
                "<aside class=\"callout\"><div class=\"callout-label\">{}</div>{}</aside>",
                escape_html(&string_or(attr(node, "kind"), "info")),
                self.children(node)?
            ),
            "toggle" => format!(
                "<details open><summary>{}</summary>{}</details>",
                escape_html(&string_or(attr(node, "summary"), "Details")),
                self.children(node)?
            ),
            "codeBlock" => {
                let code: String = node
                    .content
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .map(|child| child.text.as_deref().unwrap_or_default())
                    .collect();
                format!(
                    "<pre><code class=\"language-{}\">{}</code></pre>",
                    escape_value(attr(node, "language")),
                    escape_html(&code)
                )
            }
            "mathBlock" => {
                let latex = string_or(attr(node, "latex"), "");
                match self.math.display.get(&latex) {
                    Some(markup) => markup.clone(),
                    None => format!("<pre>{}</pre>", escape_value(attr(node, "latex"))),
                }
            }
            "bulletList" => format!("{}</ul>", self.items(node, "<ul>", false)?),
            "orderedList" => {
                let start = number_or(attr(node, "start"), 1.0);
                let open = format!("<ol start=\"{}\">", number_to_string(start));
                format!("{}</ol>", self.items(node, &open, false)?)
            }
            "taskList" => format!("{}</ul>", self.items(node, "<ul class=\"tasks\">", true)?),
            "listItem" | "taskItem" | "tableCell" | "tableHeader" => self.children(node)?,
            "table" => {
                let mut out = String::from("<table>");
                for row in node.content.as_deref().unwrap_or_default() {
                    out.push_str("<tr>");
                    for cell in row.content.as_deref().unwrap_or_default() {
                        let tag = if cell.kind == "tableHeader" {
                            "th"
                        } else {
                            "td"
                        };
                        out.push_str(&format!("<{tag}>{}</{tag}>", self.children(cell)?));
                    }
                    out.push_str("</tr>");
                }
                out.push_str("</table>");
                out
            }
            "image" => {
                let id = string_or(attr(node, "assetId"), "");
                match self.asset_url(&id)? {
                    None => format!(
                        "<p>[{}]</p>",
                        escape_html(&string_or(attr(node, "caption"), "Image"))
                    ),
                    Some(source) => {
                        let alt = match attr(node, "alt") {
                            None | Some(Value::Null) => attr(node, "caption"),
                            some => some,
                        };
                        format!(
                            "<figure><img src=\"{}\" alt=\"{}\"><figcaption>{}</figcaption></figure>",
                            escape_html(&source),
                            escape_value(alt),
                            escape_value(attr(node, "caption"))
                        )
                    }
                }
            }
            "drawing" | "mindMap" => {
                let fallback = if node.kind == "mindMap" {
                    "Mind map"
                } else {
                    "Drawing"
                };
                let svg = attr(node, "svg")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let title = escape_html(&string_or(attr(node, "title"), fallback));
                // As an image, never inline: inline SVG runs its scripts.
                if svg.is_empty() {
                    format!("<p>[{title}]</p>")
                } else {
                    format!(
                        "<figure><img src=\"data:image/svg+xml;charset=utf-8,{}\" alt=\"{title}\"><figcaption>{title}</figcaption></figure>",
                        encode_uri_component(svg)
                    )
                }
            }
            _ => self.children(node)?,
        })
    }
}

/// `Number(value ?? fallback)`: absent and `null` both take the fallback.
pub(super) fn number_or(value: Option<&Value>, fallback: f64) -> f64 {
    match value {
        None | Some(Value::Null) => fallback,
        Some(value) => to_number(value),
    }
}

/// `Math.min(high, Math.max(low, value))`, NaN and all.
pub(super) fn js_clamp(value: f64, low: f64, high: f64) -> f64 {
    if value.is_nan() {
        return f64::NAN;
    }
    value.max(low).min(high)
}

/// `docToSemanticHtml`.
pub fn doc_to_semantic_html(
    doc: &NoteDoc,
    assets: &dyn AssetStore,
    math: &MathMarkup,
    language: Option<&str>,
    id_prefix: &str,
) -> Result<String, String> {
    let references = note_references(doc, id_prefix);
    let mut html = Html {
        assets,
        math,
        notes: references.iter().cloned().collect(),
        urls: HashMap::new(),
    };
    let mut body = String::new();
    for node in &doc.content {
        body.push_str(&html.block(node)?);
    }
    let french = language.is_some_and(|language| language.starts_with("fr"));
    let back = if french {
        "Retour à l’appel"
    } else {
        "Back to reference"
    };
    let section = |kind: &str, title: &str| {
        let notes: Vec<&NoteReference> = references
            .iter()
            .map(|(_, reference)| reference)
            .filter(|reference| reference.kind == kind)
            .collect();
        if notes.is_empty() {
            return String::new();
        }
        let items: String = notes
            .iter()
            .map(|reference| {
                format!(
                    "<li id=\"{id}\" value=\"{number}\">{} <a class=\"note-back\" href=\"#ref-{id}\" aria-label=\"{back}\">↩</a></li>",
                    escape_html(&reference.note),
                    id = reference.id,
                    number = reference.number
                )
            })
            .collect();
        format!(
            "<section class=\"document-notes {kind}s\"><h2>{title}</h2><ol>{items}</ol></section>"
        )
    };
    Ok(format!(
        "{body}{}{}",
        section(
            "footnote",
            if french {
                "Notes de bas de page"
            } else {
                "Footnotes"
            }
        ),
        section("endnote", if french { "Notes de fin" } else { "Endnotes" })
    ))
}

/// `completeHtmlDocument`: the page, its stylesheet and a policy that no
/// script runs in it.
pub fn complete_html_document(
    title: &str,
    body: &str,
    toc: Option<&str>,
    language: Option<&str>,
) -> String {
    format!(
        "<!doctype html><html lang=\"{}\"><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"{EXPORT_CSP}\"><meta name=\"viewport\" content=\"width=device-width\"><title>{}</title><style>{EXPORT_STYLES}</style></head><body>{}{body}</body></html>",
        escape_html(language.unwrap_or("en")),
        escape_html(title),
        toc.unwrap_or_default()
    )
}

pub fn export_html(
    notes: &[ExportNote],
    courses: &[ExportCourse],
    assets: &dyn AssetStore,
    math: &MathMarkup,
    layout: Layout,
    include_toc: bool,
    language: Option<&str>,
) -> Result<ExportFiles, String> {
    let mut files = ExportFiles::default();
    let untitled = |note: &ExportNote| -> String {
        if note.title.is_empty() {
            "Untitled note".to_owned()
        } else {
            note.title.clone()
        }
    };
    match layout {
        Layout::Combined => {
            let mut body = String::new();
            for note in notes {
                body.push_str(&format!(
                    "<article class=\"note\" id=\"note-{}\"><h1>{}</h1>{}</article>",
                    escape_html(&note.id),
                    escape_html(&untitled(note)),
                    doc_to_semantic_html(
                        &note.doc,
                        assets,
                        math,
                        language,
                        &format!("{}-", note.id)
                    )?
                ));
            }
            let toc = (include_toc && notes.len() > 1).then(|| {
                let items: String = notes
                    .iter()
                    .map(|note| {
                        format!(
                            "<li><a href=\"#note-{}\">{}</a></li>",
                            escape_html(&note.id),
                            escape_html(&untitled(note))
                        )
                    })
                    .collect();
                format!("<nav class=\"toc\"><h1>Contents</h1><ol>{items}</ol></nav>")
            });
            let base = super::base_name(notes);
            files.set(
                format!("{base}.html"),
                FileContents::Bytes(
                    complete_html_document(&base, &body, toc.as_deref(), language).into_bytes(),
                ),
            );
        }
        Layout::Separate => {
            for note in notes {
                let body = format!(
                    "<article><h1>{}</h1>{}</article>",
                    escape_html(&note.title),
                    doc_to_semantic_html(&note.doc, assets, math, language, "")?
                );
                files.set(
                    super::note_path(note, courses, "html"),
                    FileContents::Bytes(
                        complete_html_document(&note.title, &body, None, language).into_bytes(),
                    ),
                );
            }
        }
    }
    Ok(files)
}

#[cfg(all(test, feature = "whatwg-url"))]
mod tests {
    use super::*;

    /// What `new URL()` decided for each, in Node 22: the native parser must
    /// keep exactly the links the browser's would.
    #[test]
    fn keeps_the_links_the_browser_would() {
        let cases: &[(&str, bool)] = &[
            ("https://example.com/a?b=c#d", true),
            ("  https://example.com", true),
            ("HTTPS:example.com", true),
            ("mailto:", true),
            ("mailto:someone@example.org", true),
            ("http://", false),
            ("https:", false),
            ("https://exa mple.com", false),
            ("https://[::1]/", true),
            ("https://例え.jp/パス", true),
            ("#anchor", true),
            ("notabene-pdf:attachment-1?page=7", true),
            ("javascript:alert(1)", false),
            ("JaVaScRiPt:alert(1)", false),
            ("data:text/html,<b>x</b>", false),
            ("file:///etc/passwd", false),
            ("ftp://example.com", false),
            ("   ", false),
            ("relative/path", false),
            ("http://a\"onmouseover=\"x", true),
            ("https://a%zz.com", false),
            ("https://xn--a.com", false),
            ("http://1.2.3.4.5", false),
            ("https://ex%41mple.com", true),
            ("mailto:a b", true),
            ("https://a\tb.com", true),
            ("\u{0}https://x.com", true),
        ];
        for &(href, keep) in cases {
            let value = Value::String(href.to_owned());
            assert_eq!(exportable_href(Some(&value)).is_some(), keep, "{href:?}");
        }
    }
}
