//! Word documents, written as `docx` 9 wrote them for `notesToDocx`.
//!
//! WordprocessingML by hand, part for part what the npm package produced:
//! the same paragraphs, runs and properties in the same order, the same
//! relationships, media named and shared the same way, and a table of
//! contents filled in from the headings it lists. The parts that never
//! change are templates in `docx/`, copied from the package's own output.
//! The export parity test checks every normalized part against the output
//! from the former TypeScript renderer.
//!
//! What is deliberately not copied: `docx` numbered drawings and bookmarks
//! from counters shared by the whole webview, so a second export in a session
//! went on from the first one's numbers. Each document starts at 1 here.

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

use serde::Deserialize;
use serde_json::Value;

use super::html::{js_clamp, note_references, number_or};
use super::{AssetStore, ExportNote};
use crate::doc::DocNode;
use crate::js::{number_to_string, string_or, to_js_string, truthy};
use crate::unicode::js_trim;

const STYLES: &str = include_str!("docx/styles.xml");
const NUMBERING: &str = include_str!("docx/numbering.xml");
const NUMBERING_ORDERED: &str = include_str!("docx/numbering-ordered.xml");
const SETTINGS: &str = include_str!("docx/settings.xml");
const FONT_TABLE: &str = include_str!("docx/fontTable.xml");
const THEME: &str = include_str!("docx/theme1.xml");
const APP: &str = include_str!("docx/app.xml");
const CUSTOM: &str = include_str!("docx/custom.xml");
const PACKAGE_RELS: &str = include_str!("docx/package.rels");
const DOCUMENT_OPEN: &str = include_str!("docx/document-open.xml");
const HEADER_OPEN: &str = include_str!("docx/header-open.xml");
const FOOTER_OPEN: &str = include_str!("docx/footer-open.xml");
const FOOTER_PAGE: &str = include_str!("docx/footer-page.xml");
const FOOTNOTES_OPEN: &str = include_str!("docx/footnotes-open.xml");
const ENDNOTES_OPEN: &str = include_str!("docx/endnotes-open.xml");

const EMPTY_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"#;
const RELATIONSHIP: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";

/// The fallback Word shows where it cannot draw an SVG: one clear pixel.
const TRANSPARENT_PNG: [u8; 69] = [
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0,
    0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 100, 248, 207, 240, 31, 0,
    5, 254, 2, 254, 95, 14, 214, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

/// Twips between an A4 page's margins: every table is as wide as this.
const TEXT_WIDTH: f64 = 9746.0;
const EMUS_PER_PIXEL: f64 = 9525.0;

const MONO: &str =
    r#"<w:rFonts w:ascii="SF Mono" w:cs="SF Mono" w:eastAsia="SF Mono" w:hAnsi="SF Mono"/>"#;
const PAGE_BREAK: &str = r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#;
const TABLE_BORDERS: &str = r#"<w:tblBorders><w:top w:val="single" w:color="D1CCC4" w:sz="4"/><w:left w:val="single" w:color="D1CCC4" w:sz="4"/><w:bottom w:val="single" w:color="D1CCC4" w:sz="4"/><w:right w:val="single" w:color="D1CCC4" w:sz="4"/><w:insideH w:val="single" w:color="D1CCC4" w:sz="4"/><w:insideV w:val="single" w:color="D1CCC4" w:sz="4"/></w:tblBorders>"#;
const CELL_MARGINS: &str = r#"<w:tcMar><w:top w:type="dxa" w:w="90"/><w:left w:type="dxa" w:w="110"/><w:bottom w:type="dxa" w:w="90"/><w:right w:type="dxa" w:w="110"/></w:tcMar>"#;
const NO_BORDER: &str = r#"w:val="nil" w:color="FFFFFF" w:sz="0""#;
const TOC_BEGIN: &str = r#"<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/><w:instrText xml:space="preserve">TOC \h \o &quot;1-6&quot;</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>"#;

/// `ManuscriptExportOptions`: a long piece of work as one document.
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Manuscript {
    pub enabled: bool,
    pub title: String,
    pub subtitle: String,
    pub author: String,
    pub running_head: String,
    pub number_sections: bool,
    pub number_figures: bool,
}

pub struct DocxOptions<'a> {
    pub include_toc: bool,
    pub language: Option<&'a str>,
    pub manuscript: Option<&'a Manuscript>,
    /// When the document was made, as `Date.prototype.toISOString` writes it.
    pub now: &'a str,
}

/// `manuscriptLabel`.
pub fn manuscript_label(key: &str, language: Option<&str>) -> &'static str {
    let french = language.is_some_and(|language| language.starts_with("fr"));
    match (key, french) {
        ("contents", true) => "Sommaire",
        ("contents", false) => "Contents",
        ("footnotes", true) => "Notes de bas de page",
        ("footnotes", false) => "Footnotes",
        ("endnotes", true) => "Notes de fin",
        ("endnotes", false) => "Endnotes",
        ("table", true) => "Tableau",
        ("table", false) => "Table",
        _ => "Figure",
    }
}

/// `SectionNumberState`: where a manuscript's numbering has got to.
#[derive(Debug, Default)]
pub struct SectionNumbers {
    pub chapter: u32,
    /// The count at each heading level; 0 where the array had a hole.
    pub headings: Vec<u32>,
    pub figure: u32,
    pub table: u32,
}

/// `nextHeadingNumber`, array arithmetic and all.
pub fn next_heading_number(state: &mut SectionNumbers, level: f64) -> String {
    let index = js_clamp(level - 1.0, 0.0, 5.0);
    let keep = if index.is_nan() {
        // `headings[NaN]` is a property, not an element, and `splice(NaN)`
        // empties the array.
        0
    } else if index.fract() != 0.0 {
        // Likewise for a fractional level: the count goes on a property, and
        // `splice` and `slice` truncate.
        (index + 1.0).trunc() as usize
    } else {
        let at = index as usize;
        if state.headings.len() <= at {
            state.headings.resize(at + 1, 0);
        }
        state.headings[at] += 1;
        at + 1
    };
    state.headings.truncate(keep);
    let mut parts = vec![state.chapter.to_string()];
    parts.extend(
        state
            .headings
            .iter()
            .filter(|&&part| part > 0)
            .map(u32::to_string),
    );
    parts.join(".")
}

/// The `xml` package's escaping, which `docx` kept: the five entities, and
/// the control characters XML 1.0 cannot carry dropped.
fn escape_into(value: &str, out: &mut String) {
    for character in value.chars() {
        match character {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\u{0}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' => {}
            other => out.push(other),
        }
    }
}

fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    escape_into(value, &mut out);
    out
}

/// `Math.min`: NaN wins, where `f64::min` would take the other side.
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `Math.round`.
fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn on_off(name: &str, value: bool, out: &mut String) {
    if value {
        out.push_str(&format!("<w:{name}/>"));
    } else {
        out.push_str(&format!(r#"<w:{name} w:val="false"/>"#));
    }
}

/// What a `TextRun` was given. `None` is an option left out, which writes
/// nothing; `Some(false)` writes the property switched off.
#[derive(Default, Clone)]
struct RunStyle {
    mono: bool,
    bold: Option<bool>,
    italics: Option<bool>,
    strike: Option<bool>,
    color: Option<&'static str>,
    character_spacing: Option<u32>,
    size: Option<u32>,
    highlight: bool,
    underline: bool,
}

impl RunStyle {
    fn bold() -> Self {
        Self {
            bold: Some(true),
            ..Self::default()
        }
    }

    /// `w:rPr` in `RunProperties`' order, or nothing when it would be empty.
    fn properties(&self) -> String {
        let mut out = String::new();
        if self.mono {
            out.push_str(MONO);
        }
        if let Some(bold) = self.bold {
            on_off("b", bold, &mut out);
            on_off("bCs", bold, &mut out);
        }
        if let Some(italics) = self.italics {
            on_off("i", italics, &mut out);
            on_off("iCs", italics, &mut out);
        }
        if let Some(strike) = self.strike {
            on_off("strike", strike, &mut out);
        }
        if let Some(color) = self.color {
            out.push_str(&format!(r#"<w:color w:val="{color}"/>"#));
        }
        if let Some(spacing) = self.character_spacing {
            out.push_str(&format!(r#"<w:spacing w:val="{spacing}"/>"#));
        }
        if let Some(size) = self.size {
            out.push_str(&format!(
                r#"<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>"#
            ));
        }
        if self.highlight {
            out.push_str(r#"<w:highlight w:val="yellow"/>"#);
        }
        if self.underline {
            out.push_str(r#"<w:u w:val="single"/>"#);
        }
        if out.is_empty() {
            out
        } else {
            format!("<w:rPr>{out}</w:rPr>")
        }
    }
}

/// A paragraph's children, and its text as `docx` read it back to list a
/// heading: what is in `w:t`, not fields, formulas or note references.
#[derive(Default)]
struct Inline {
    xml: String,
    text: String,
}

impl Inline {
    fn run(&mut self, text: &str, style: &RunStyle) {
        self.xml.push_str("<w:r>");
        self.xml.push_str(&style.properties());
        self.xml.push_str(r#"<w:t xml:space="preserve">"#);
        escape_into(text, &mut self.xml);
        self.xml.push_str("</w:t></w:r>");
        self.text.push_str(text);
    }
}

/// `externalHyperlinkTarget`: Word keeps a link's fragment apart, as the
/// hyperlink's anchor, when there is one of at most 255 UTF-16 units.
fn external_target(link: &str) -> (&str, Option<&str>) {
    match link.find('#') {
        Some(index) if index > 0 => {
            let fragment = &link[index + 1..];
            let length = fragment.encode_utf16().count();
            if length > 0 && length <= 255 {
                (&link[..index], Some(fragment))
            } else {
                (link, None)
            }
        }
        _ => (link, None),
    }
}

/// `<w:p>` with its properties and children, as `docx` closed an empty one.
fn paragraph(properties: &str, children: &str) -> String {
    match (properties.is_empty(), children.is_empty()) {
        (true, true) => "<w:p/>".to_owned(),
        (true, false) => format!("<w:p>{children}</w:p>"),
        (false, _) => format!("<w:p><w:pPr>{properties}</w:pPr>{children}</w:p>"),
    }
}

/// `new Paragraph(text)`: a run even for no text.
fn text_paragraph(text: &str) -> String {
    let mut inline = Inline::default();
    inline.run(text, &RunStyle::default());
    paragraph("", &inline.xml)
}

/// `new Paragraph({ text, ... })`: no run for no text.
fn styled_text_paragraph(properties: &str, text: &str) -> String {
    let mut inline = Inline::default();
    if !text.is_empty() {
        inline.run(text, &RunStyle::default());
    }
    paragraph(properties, &inline.xml)
}

fn style(name: &str) -> String {
    format!(r#"<w:pStyle w:val="{name}"/>"#)
}

fn math(latex: &str) -> String {
    format!("<m:oMath><m:r><m:t>{}</m:t></m:r></m:oMath>", escape(latex))
}

/// `nodeText`.
fn node_text(node: &DocNode) -> String {
    match node.kind.as_str() {
        "text" => node.text.clone().unwrap_or_default(),
        "math" | "mathBlock" => string_or(node.attr("latex"), ""),
        _ => node.children().iter().map(node_text).collect(),
    }
}

/// `String(a ?? b ?? '')`.
fn first_present(node: &DocNode, names: &[&str]) -> String {
    names
        .iter()
        .find_map(|name| match node.attr(name) {
            None | Some(Value::Null) => None,
            Some(value) => Some(to_js_string(value)),
        })
        .unwrap_or_default()
}

struct Media {
    extension: &'static str,
    bytes: Vec<u8>,
    name: String,
}

struct TocEntry {
    title: String,
    level: u8,
    id: usize,
}

struct Writer<'a> {
    assets: &'a dyn AssetStore,
    manuscript: Option<&'a Manuscript>,
    language: Option<&'a str>,
    toc: bool,
    /// The relationship id the first link gets: after the fixed parts, the
    /// headers and footers, and the theme.
    first_link: usize,
    links: Vec<String>,
    media: Vec<Media>,
    media_index: HashMap<(&'static str, u64), Vec<usize>>,
    media_counts: HashMap<&'static str, u32>,
    /// An image's bytes and the type it is written as, by asset id; `None`
    /// for one the store does not have.
    images: HashMap<String, Option<(usize, &'static str)>>,
    drawings: u32,
    headings: Vec<TocEntry>,
    /// The note being written's references: node address → (id, endnote).
    references: HashMap<usize, (u32, bool)>,
    numbers: Option<SectionNumbers>,
    ordered_lists: bool,
}

/// Where an image's relationship id goes before the links are all known:
/// `\0` never reaches the document, because escaping drops it.
fn media_placeholder(index: usize) -> String {
    format!("\u{0}{index}\u{0}")
}

impl Writer<'_> {
    /// An image in the package once per content and type, as `docx` keyed
    /// them by hash; named by type in the order first used.
    fn add_media(&mut self, extension: &'static str, bytes: Vec<u8>) -> usize {
        let mut hasher = DefaultHasher::new();
        bytes.hash(&mut hasher);
        let key = (extension, hasher.finish());
        if let Some(found) = self.media_index.get(&key).and_then(|candidates| {
            candidates
                .iter()
                .copied()
                .find(|&index| self.media[index].bytes == bytes)
        }) {
            return found;
        }
        let count = self.media_counts.entry(extension).or_insert(0);
        *count += 1;
        let index = self.media.len();
        self.media.push(Media {
            extension,
            bytes,
            name: format!("image{count}.{extension}"),
        });
        self.media_index.entry(key).or_default().push(index);
        index
    }

    fn drawing(&mut self, width: f64, height: f64, blip: &str) -> String {
        self.drawings += 1;
        let cx = number_to_string(js_round(width * EMUS_PER_PIXEL));
        let cy = number_to_string(js_round(height * EMUS_PER_PIXEL));
        let id = self.drawings;
        paragraph(
            r#"<w:jc w:val="center"/>"#,
            &format!(
                concat!(
                    r#"<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">"#,
                    r#"<wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent t="0" r="0" b="0" l="0"/>"#,
                    r#"<wp:docPr id="{id}" name=""/><wp:cNvGraphicFramePr>"#,
                    r#"<a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>"#,
                    r#"</wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">"#,
                    r#"<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">"#,
                    r#"<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">"#,
                    r#"<pic:nvPicPr><pic:cNvPr id="0" name="" descr=""/><pic:cNvPicPr>"#,
                    r#"<a:picLocks noChangeAspect="1" noChangeArrowheads="1"/></pic:cNvPicPr></pic:nvPicPr>"#,
                    r#"<pic:blipFill>{blip}<a:srcRect/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>"#,
                    r#"<pic:spPr bwMode="auto"><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>"#,
                    r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData>"#,
                    r#"</a:graphic></wp:inline></w:drawing></w:r>"#,
                ),
                cx = cx,
                cy = cy,
                id = id,
                blip = blip,
            ),
        )
    }

    fn image(&mut self, id: &str) -> Result<Option<(usize, &'static str)>, String> {
        if let Some(known) = self.images.get(id) {
            return Ok(*known);
        }
        let found = match self.assets.mime(id) {
            Some(mime) => {
                let extension = match mime.as_str() {
                    "image/png" => "png",
                    "image/gif" => "gif",
                    "image/bmp" => "bmp",
                    _ => "jpg",
                };
                let bytes = self.assets.read(id)?;
                Some((self.add_media(extension, bytes), extension))
            }
            None => None,
        };
        self.images.insert(id.to_owned(), found);
        Ok(found)
    }

    /// `imageParagraph`.
    fn image_paragraph(&mut self, node: &DocNode) -> Result<Option<String>, String> {
        if node.kind == "drawing" || node.kind == "mindMap" {
            if let Some(svg) = node.attr_str("svg").filter(|svg| !svg.is_empty()) {
                let svg = self.add_media("svg", svg.as_bytes().to_vec());
                let fallback = self.add_media("png", TRANSPARENT_PNG.to_vec());
                let blip = format!(
                    concat!(
                        r#"<a:blip r:embed="{fallback}" cstate="none"><a:extLst>"#,
                        r#"<a:ext uri="{{96DAC541-7B7A-43D3-8B79-37D633B846F1}}">"#,
                        r#"<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="{svg}"/>"#,
                        r#"</a:ext></a:extLst></a:blip>"#
                    ),
                    fallback = media_placeholder(fallback),
                    svg = media_placeholder(svg),
                );
                return Ok(Some(self.drawing(620.0, 360.0, &blip)));
            }
        }
        if node.kind != "image" {
            return Ok(None);
        }
        let Some((media, _)) = self.image(&string_or(node.attr("assetId"), ""))? else {
            return Ok(Some(text_paragraph(&format!(
                "[{}]",
                string_or(node.attr("caption"), "Image")
            ))));
        };
        let width = js_min(620.0, number_or(node.attr("width"), 620.0));
        let height = js_min(440.0, number_or(node.attr("height"), 360.0));
        let blip = format!(
            r#"<a:blip r:embed="{}" cstate="none"/>"#,
            media_placeholder(media)
        );
        Ok(Some(self.drawing(width, height, &blip)))
    }

    /// `inlineRuns`.
    fn inline(&mut self, node: &DocNode, out: &mut Inline) {
        match node.kind.as_str() {
            "wikiLink" => {
                let label = if truthy(node.attr("label")) {
                    node.attr("label")
                } else if truthy(node.attr("title")) {
                    node.attr("title")
                } else {
                    None
                };
                out.run(
                    &label.map(to_js_string).unwrap_or_default(),
                    &RunStyle::default(),
                );
            }
            "taskRef" => out.run(
                &format!("☐ {}", string_or(node.attr("label"), "")),
                &RunStyle::default(),
            ),
            "footnote" => {
                if let Some(&(id, endnote)) =
                    self.references.get(&(std::ptr::from_ref(node) as usize))
                {
                    let (style, element) = if endnote {
                        ("EndnoteReference", "endnoteReference")
                    } else {
                        ("FootnoteReference", "footnoteReference")
                    };
                    out.xml.push_str(&format!(
                        r#"<w:r><w:rPr><w:rStyle w:val="{style}"/></w:rPr><w:{element} w:id="{id}"/></w:r>"#
                    ));
                }
            }
            "math" => out.xml.push_str(&math(&string_or(node.attr("latex"), ""))),
            "text" => self.text(node, out),
            _ => {
                for child in node.children() {
                    self.inline(child, out);
                }
            }
        }
    }

    fn text(&mut self, node: &DocNode, out: &mut Inline) {
        let text = node.text.as_deref().unwrap_or("");
        let marks = node.marks.as_deref();
        let has = |kind: &str| marks.map(|marks| marks.iter().any(|mark| mark.kind == kind));
        let mut style = RunStyle {
            mono: has("code") == Some(true),
            bold: has("bold"),
            italics: has("italic"),
            strike: has("strike"),
            highlight: has("highlight") == Some(true),
            underline: has("underline") == Some(true),
            ..RunStyle::default()
        };
        let link = marks.and_then(|marks| marks.iter().find(|mark| mark.kind == "link"));
        let href =
            link.map(|mark| string_or(mark.attrs.as_ref().and_then(|attrs| attrs.get("href")), ""));
        match href.filter(|href| {
            let lower = href.get(..7).unwrap_or(href).to_ascii_lowercase();
            lower.starts_with("http:")
                || lower.starts_with("https:")
                || lower.starts_with("mailto:")
        }) {
            Some(href) => {
                let id = self.first_link + self.links.len();
                style.color = Some("2768AD");
                style.underline = true;
                let mut run = Inline::default();
                run.run(text, &style);
                let (target, anchor) = external_target(&href);
                self.links.push(target.to_owned());
                let anchor = anchor.map_or_else(String::new, |anchor| {
                    format!(r#" w:anchor="{}""#, escape(anchor))
                });
                out.xml.push_str(&format!(
                    r#"<w:hyperlink w:history="1"{anchor} r:id="rId{id}">{}</w:hyperlink>"#,
                    run.xml
                ));
                out.text.push_str(&run.text);
            }
            None => out.run(text, &style),
        }
    }

    fn inline_children(&mut self, node: &DocNode, out: &mut Inline) {
        for child in node.children() {
            self.inline(child, out);
        }
    }

    /// `paragraphRuns`: a container's paragraphs run together.
    fn paragraph_runs(&mut self, node: &DocNode, out: &mut Inline) {
        for child in node.children() {
            if child.kind == "paragraph" {
                self.inline_children(child, out);
            } else {
                self.inline(child, out);
            }
        }
    }

    /// A paragraph that may be a heading. The table of contents lists a
    /// Heading 1–6 with any text, and bookmarks it inside its properties.
    fn heading_paragraph(&mut self, properties: &str, inline: Inline, level: Option<u8>) -> String {
        match level {
            Some(level)
                if self.toc && (1..=6).contains(&level) && !js_trim(&inline.text).is_empty() =>
            {
                let id = self.headings.len() + 1;
                self.headings.push(TocEntry {
                    title: inline.text.replace(['\t', '\n'], " "),
                    level,
                    id,
                });
                paragraph(
                    properties,
                    &format!(
                        r#"<w:bookmarkStart w:name="_Toc{id}" w:id="{id}"/>{}<w:bookmarkEnd w:id="{id}"/>"#,
                        inline.xml
                    ),
                )
            }
            _ => paragraph(properties, &inline.xml),
        }
    }

    fn number_figures(&self) -> bool {
        self.manuscript
            .is_some_and(|manuscript| manuscript.number_figures)
    }

    /// `blocks`.
    fn blocks(&mut self, nodes: &[DocNode], out: &mut String) -> Result<(), String> {
        for node in nodes {
            if let Some(image) = self.image_paragraph(node)? {
                out.push_str(&image);
                let caption = first_present(node, &["caption", "title"]);
                if !caption.is_empty() || self.number_figures() {
                    let prefix = match (self.number_figures(), self.numbers.as_mut()) {
                        (true, Some(numbers)) => {
                            numbers.figure += 1;
                            format!(
                                "{} {}",
                                manuscript_label("figure", self.language),
                                numbers.figure
                            )
                        }
                        _ => String::new(),
                    };
                    let text = [prefix, caption]
                        .into_iter()
                        .filter(|part| !part.is_empty())
                        .collect::<Vec<_>>()
                        .join(". ");
                    out.push_str(&styled_text_paragraph(
                        &format!(r#"{}<w:jc w:val="center"/>"#, style("Caption")),
                        &text,
                    ));
                }
                continue;
            }
            match node.kind.as_str() {
                "paragraph" => {
                    let mut inline = Inline::default();
                    self.inline_children(node, &mut inline);
                    out.push_str(&paragraph("", &inline.xml));
                }
                "heading" => self.heading(node, out),
                "bulletList" | "orderedList" | "taskList" => self.list(node, out),
                "blockquote" => {
                    let mut inline = Inline::default();
                    self.paragraph_runs(node, &mut inline);
                    out.push_str(&paragraph(
                        concat!(
                            r#"<w:pBdr><w:left w:val="single" w:color="AAA59D" w:sz="14" w:space="8"/></w:pBdr>"#,
                            r#"<w:spacing w:after="160" w:before="100"/><w:ind w:left="360"/>"#
                        ),
                        &inline.xml,
                    ));
                }
                "callout" => self.callout(node, out)?,
                "toggle" => {
                    let mut inline = Inline::default();
                    inline.run(
                        &format!("{}: ", string_or(node.attr("summary"), "Details")),
                        &RunStyle {
                            color: Some("A8602D"),
                            ..RunStyle::bold()
                        },
                    );
                    self.paragraph_runs(node, &mut inline);
                    out.push_str(&paragraph(
                        r#"<w:spacing w:after="120" w:before="100"/><w:ind w:left="260"/>"#,
                        &inline.xml,
                    ));
                }
                "codeBlock" => {
                    let mut inline = Inline::default();
                    inline.run(
                        &node_text(node),
                        &RunStyle {
                            mono: true,
                            ..RunStyle::default()
                        },
                    );
                    out.push_str(&paragraph(
                        concat!(
                            r#"<w:shd w:fill="F3F1ED" w:val="clear"/><w:spacing w:after="180" w:before="100"/>"#,
                            r#"<w:ind w:left="180" w:right="180"/>"#
                        ),
                        &inline.xml,
                    ));
                }
                "mathBlock" => {
                    out.push_str(&paragraph("", &math(&string_or(node.attr("latex"), ""))));
                }
                "table" => self.table(node, out),
                "horizontalRule" => out.push_str(&paragraph(
                    concat!(
                        r#"<w:pBdr><w:bottom w:val="single" w:color="CBC6BE" w:sz="5"/></w:pBdr>"#,
                        r#"<w:spacing w:after="180" w:before="100"/>"#
                    ),
                    "",
                )),
                _ => {
                    let text = node_text(node);
                    if !text.is_empty() {
                        out.push_str(&text_paragraph(&text));
                    }
                }
            }
        }
        Ok(())
    }

    fn heading(&mut self, node: &DocNode, out: &mut String) {
        let source = js_clamp(number_or(node.attr("level"), 1.0), 1.0, 6.0);
        let manuscript = self.manuscript;
        let display = js_min(source + if manuscript.is_some() { 1.0 } else { 0.0 }, 6.0);
        // `levels[displayLevel - 1]`: no heading style for a level that is
        // not a whole number.
        let level =
            (display.fract() == 0.0 && (1.0..=6.0).contains(&display)).then_some(display as u8);
        let mut inline = Inline::default();
        if let (Some(manuscript), Some(numbers)) = (manuscript, self.numbers.as_mut()) {
            if manuscript.number_sections {
                let number = next_heading_number(numbers, source);
                inline.run(&format!("{number} "), &RunStyle::bold());
            }
        }
        self.inline_children(node, &mut inline);
        let properties = level.map_or_else(String::new, |level| style(&format!("Heading{level}")));
        out.push_str(&self.heading_paragraph(&properties, inline, level));
    }

    fn list(&mut self, node: &DocNode, out: &mut String) {
        for (index, item) in node.children().iter().enumerate() {
            let mut inline = Inline::default();
            if node.kind == "taskList" {
                inline.run(
                    if truthy(item.attr("checked")) {
                        "☑  "
                    } else {
                        "☐  "
                    },
                    &RunStyle {
                        color: Some("A8602D"),
                        ..RunStyle::default()
                    },
                );
            }
            self.paragraph_runs(item, &mut inline);
            let properties = match node.kind.as_str() {
                "bulletList" => format!(
                    r#"{}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>"#,
                    style("ListParagraph")
                ),
                "orderedList" => {
                    self.ordered_lists = true;
                    format!(
                        r#"{}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>{}"#,
                        style("ListParagraph"),
                        if index == 0 {
                            "<w:contextualSpacing/>"
                        } else {
                            ""
                        }
                    )
                }
                _ => String::new(),
            };
            out.push_str(&paragraph(&properties, &inline.xml));
        }
    }

    fn callout(&mut self, node: &DocNode, out: &mut String) -> Result<(), String> {
        let kind = string_or(node.attr("kind"), "info");
        let (accent, fill) = if kind == "important" {
            ("9D4D67", "FAEFF3")
        } else {
            ("A8602D", "F8F0E9")
        };
        let accent_border = format!(r#"w:val="single" w:color="{accent}" w:sz="22""#);
        let mut label = Inline::default();
        label.run(
            &if kind == "warn" {
                "WARNING".to_owned()
            } else {
                kind.to_uppercase()
            },
            &RunStyle {
                color: Some(accent),
                character_spacing: Some(10),
                size: Some(16),
                ..RunStyle::bold()
            },
        );
        out.push_str(&format!(
            concat!(
                r#"<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/><w:tblBorders>"#,
                r#"<w:top {none}/><w:left {accent}/><w:bottom {none}/><w:right {none}/>"#,
                r#"<w:insideH {none}/><w:insideV {none}/></w:tblBorders><w:tblLayout w:type="fixed"/>"#,
                r#"</w:tblPr><w:tblGrid><w:gridCol w:w="9746"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr>"#,
                r#"<w:tc><w:tcPr><w:tcBorders><w:top {none}/><w:left {accent}/><w:bottom {none}/><w:right {none}/>"#,
                r#"</w:tcBorders><w:shd w:fill="{fill}" w:val="clear"/><w:tcMar><w:top w:type="dxa" w:w="150"/>"#,
                r#"<w:left w:type="dxa" w:w="190"/><w:bottom w:type="dxa" w:w="100"/><w:right w:type="dxa" w:w="190"/>"#,
                r#"</w:tcMar></w:tcPr>{label}"#
            ),
            none = NO_BORDER,
            accent = accent_border,
            fill = fill,
            label = paragraph(r#"<w:spacing w:after="80"/>"#, &label.xml),
        ));
        self.blocks(node.children(), out)?;
        out.push_str("</w:tc></w:tr></w:tbl>");
        let mut spacer = Inline::default();
        spacer.run(
            "",
            &RunStyle {
                size: Some(2),
                ..RunStyle::default()
            },
        );
        out.push_str(&paragraph(
            r#"<w:spacing w:after="90" w:line="20"/>"#,
            &spacer.xml,
        ));
        Ok(())
    }

    fn table(&mut self, node: &DocNode, out: &mut String) {
        if let (true, Some(numbers)) = (self.number_figures(), self.numbers.as_mut()) {
            numbers.table += 1;
            let caption = format!(
                "{} {}",
                manuscript_label("table", self.language),
                numbers.table
            );
            out.push_str(&styled_text_paragraph(&style("Caption"), &caption));
        }
        let rows = node.children();
        let columns = rows
            .iter()
            .map(|row| row.children().len())
            .max()
            .unwrap_or(0);
        out.push_str(r#"<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/>"#);
        out.push_str(TABLE_BORDERS);
        out.push_str(r#"<w:tblLayout w:type="fixed"/></w:tblPr>"#);
        if columns == 0 {
            out.push_str("<w:tblGrid/>");
        } else {
            let width = number_to_string(js_round(TEXT_WIDTH / columns as f64));
            out.push_str("<w:tblGrid>");
            for _ in 0..columns {
                out.push_str(&format!(r#"<w:gridCol w:w="{width}"/>"#));
            }
            out.push_str("</w:tblGrid>");
        }
        for row in rows {
            if row.children().is_empty() {
                // An empty row is left out, as `docx` left it.
                continue;
            }
            out.push_str("<w:tr>");
            for cell in row.children() {
                let header = cell.kind == "tableHeader";
                out.push_str("<w:tc><w:tcPr>");
                if header {
                    out.push_str(r#"<w:shd w:fill="F3F1ED" w:val="clear"/>"#);
                }
                out.push_str(CELL_MARGINS);
                out.push_str("</w:tcPr>");
                let mut inline = Inline::default();
                self.paragraph_runs(cell, &mut inline);
                let mut bold = String::new();
                on_off("b", header, &mut bold);
                on_off("bCs", header, &mut bold);
                out.push_str(&paragraph(&format!("<w:rPr>{bold}</w:rPr>"), &inline.xml));
                out.push_str("</w:tc>");
            }
            out.push_str("</w:tr>");
        }
        out.push_str("</w:tbl>");
    }
}

fn table_of_contents(label: &str, entries: &[TocEntry]) -> String {
    let label = escape(label);
    let mut out = paragraph(
        &style("Title"),
        &format!(r#"<w:r><w:t xml:space="preserve">{label}</w:t></w:r>"#),
    );
    out.push_str(&format!(
        concat!(
            r#"<w:sdt><w:sdtPr><w:alias w:val="{label}"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>"#,
            r#"<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>"#
        ),
        label = label
    ));
    if entries.is_empty() {
        // Left for Word to fill in.
        out.push_str(&paragraph("", TOC_BEGIN));
    }
    for (index, entry) in entries.iter().enumerate() {
        out.push_str(&paragraph(
            &format!(
                r#"{}<w:tabs><w:tab w:val="right" w:pos="9746" w:leader="dot"/></w:tabs>"#,
                style(&format!("TOC{}", entry.level))
            ),
            &format!(
                concat!(
                    "{begin}",
                    r#"<w:hyperlink w:history="1" w:anchor="_Toc{id}"><w:r><w:t xml:space="preserve">{title}</w:t></w:r>"#,
                    r#"<w:r><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/>"#,
                    r#"<w:instrText xml:space="preserve">PAGEREF _Toc{id} \h</w:instrText>"#,
                    r#"<w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/></w:r></w:hyperlink>"#
                ),
                begin = if index == 0 { TOC_BEGIN } else { "" },
                id = entry.id,
                title = escape(&entry.title),
            ),
        ));
    }
    out.push_str(
        r#"<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>"#,
    );
    out.push_str(PAGE_BREAK);
    out
}

fn note_part(open: &str, element: &str, reference: &str, notes: &[String]) -> String {
    let mut out = open.to_owned();
    for (index, note) in notes.iter().enumerate() {
        let mut inline = Inline::default();
        inline.run(note, &RunStyle::default());
        out.push_str(&format!(
            r#"<w:{element} w:id="{id}"><w:p><w:r><w:rPr><w:rStyle w:val="{reference}"/></w:rPr><w:{element}Ref/></w:r>{runs}</w:p></w:{element}>"#,
            id = index + 1,
            runs = inline.xml,
        ));
    }
    out.push_str(&format!("</w:{element}s>"));
    out
}

fn relationship(id: usize, kind: &str, target: &str, external: bool) -> String {
    format!(
        r#"<Relationship Id="rId{id}" Type="{RELATIONSHIP}{kind}" Target="{}"{}/>"#,
        escape(target),
        if external {
            r#" TargetMode="External""#
        } else {
            ""
        }
    )
}

/// `notesToDocx`: one Word document of the notes, as a zip.
pub fn notes_to_docx(
    notes: &[ExportNote],
    assets: &dyn AssetStore,
    options: &DocxOptions,
) -> Result<Vec<u8>, String> {
    let manuscript = options.manuscript.filter(|manuscript| manuscript.enabled);
    let title = manuscript
        .map(|manuscript| js_trim(&manuscript.title))
        .filter(|title| !title.is_empty())
        .or_else(|| {
            notes
                .first()
                .map(|note| note.title.as_str())
                .filter(|title| !title.is_empty())
        })
        .unwrap_or("Untitled manuscript")
        .to_owned();

    // Footnotes and endnotes are numbered through the whole document.
    let mut footnotes = Vec::new();
    let mut endnotes = Vec::new();
    let references: Vec<HashMap<usize, (u32, bool)>> = notes
        .iter()
        .map(|note| {
            note_references(&note.doc, "")
                .into_iter()
                .map(|(address, reference)| {
                    let endnote = reference.kind == "endnote";
                    let list = if endnote {
                        &mut endnotes
                    } else {
                        &mut footnotes
                    };
                    list.push(reference.note);
                    (address, (list.len() as u32, endnote))
                })
                .collect()
        })
        .collect();

    // styles, numbering, footnotes, endnotes, settings; then the headers and
    // footers; then the theme.
    let headers_and_footers = if manuscript.is_some() { 4 } else { 1 };
    let theme = 6 + headers_and_footers;
    let mut writer = Writer {
        assets,
        manuscript,
        language: options.language,
        toc: options.include_toc,
        first_link: theme + 1,
        links: Vec::new(),
        media: Vec::new(),
        media_index: HashMap::new(),
        media_counts: HashMap::new(),
        images: HashMap::new(),
        drawings: 0,
        headings: Vec::new(),
        references: HashMap::new(),
        numbers: None,
        ordered_lists: false,
    };

    let mut front = String::new();
    if let Some(manuscript) = manuscript {
        front.push_str(&styled_text_paragraph(&style("Title"), &title));
        if !manuscript.subtitle.is_empty() {
            front.push_str(&styled_text_paragraph(
                r#"<w:spacing w:after="240" w:before="120"/><w:jc w:val="center"/>"#,
                &manuscript.subtitle,
            ));
        }
        front.push_str(&styled_text_paragraph(
            r#"<w:spacing w:before="360"/><w:jc w:val="center"/>"#,
            &manuscript.author,
        ));
        front.push_str(PAGE_BREAK);
    }

    let mut body = String::new();
    let (mut figure, mut table) = (0, 0);
    for (index, (note, references)) in notes.iter().zip(references).enumerate() {
        let chapter = index as u32 + 1;
        writer.numbers = manuscript.map(|_| SectionNumbers {
            chapter,
            headings: Vec::new(),
            figure,
            table,
        });
        writer.references = references;
        let mut properties = style(if manuscript.is_some() {
            "Heading1"
        } else {
            "Title"
        });
        if index > 0 {
            properties.push_str("<w:pageBreakBefore/>");
        }
        let mut heading = Inline::default();
        heading.run(
            &format!(
                "{}{}",
                if manuscript.is_some_and(|manuscript| manuscript.number_sections) {
                    format!("{chapter} ")
                } else {
                    String::new()
                },
                if note.title.is_empty() {
                    "Untitled note"
                } else {
                    &note.title
                }
            ),
            &RunStyle::default(),
        );
        let level = manuscript.map(|_| 1);
        body.push_str(&writer.heading_paragraph(&properties, heading, level));
        writer.blocks(&note.doc.content, &mut body)?;
        if let Some(numbers) = &writer.numbers {
            figure = numbers.figure;
            table = numbers.table;
        }
    }

    let contents = if options.include_toc {
        table_of_contents(
            manuscript_label("contents", options.language),
            &writer.headings,
        )
    } else {
        String::new()
    };

    // Images come after the links, and the font table after them.
    let first_media = writer.first_link + writer.links.len();
    let mut document = String::with_capacity(DOCUMENT_OPEN.len() + body.len() + 2048);
    document.push_str(DOCUMENT_OPEN);
    document.push_str("<w:body>");
    document.push_str(&front);
    document.push_str(&contents);
    for (index, part) in body.split('\u{0}').enumerate() {
        if index % 2 == 0 {
            document.push_str(part);
        } else {
            let media: usize = part
                .parse()
                .map_err(|_| "storage_failed:bad media marker".to_owned())?;
            document.push_str(&format!("rId{}", first_media + media));
        }
    }
    document.push_str("<w:sectPr>");
    if manuscript.is_some() {
        document.push_str(concat!(
            r#"<w:headerReference w:type="default" r:id="rId6"/><w:headerReference w:type="first" r:id="rId7"/>"#,
            r#"<w:footerReference w:type="default" r:id="rId8"/><w:footerReference w:type="first" r:id="rId9"/>"#
        ));
    } else {
        document.push_str(r#"<w:footerReference w:type="default" r:id="rId6"/>"#);
    }
    document.push_str(concat!(
        r#"<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>"#,
        r#"<w:pgMar w:top="960" w:right="1080" w:bottom="1080" w:left="1080" w:header="708" w:footer="708" w:gutter="0"/>"#,
        "<w:pgNumType/>"
    ));
    document.push_str(if manuscript.is_some() {
        "<w:titlePg/>"
    } else {
        r#"<w:titlePg w:val="false"/>"#
    });
    document.push_str(r#"<w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>"#);

    let mut rels = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    );
    for (id, (kind, target)) in [
        ("styles", "styles.xml"),
        ("numbering", "numbering.xml"),
        ("footnotes", "footnotes.xml"),
        ("endnotes", "endnotes.xml"),
        ("settings", "settings.xml"),
    ]
    .into_iter()
    .enumerate()
    {
        rels.push_str(&relationship(id + 1, kind, target, false));
    }
    let parts: &[(&str, &str)] = if manuscript.is_some() {
        &[
            ("header", "header1.xml"),
            ("header", "header2.xml"),
            ("footer", "footer1.xml"),
            ("footer", "footer2.xml"),
        ]
    } else {
        &[("footer", "footer1.xml")]
    };
    for (index, (kind, target)) in parts.iter().enumerate() {
        rels.push_str(&relationship(6 + index, kind, target, false));
    }
    rels.push_str(&relationship(theme, "theme", "theme/theme1.xml", false));
    for (index, link) in writer.links.iter().enumerate() {
        rels.push_str(&relationship(
            writer.first_link + index,
            "hyperlink",
            link,
            true,
        ));
    }
    for (index, media) in writer.media.iter().enumerate() {
        rels.push_str(&relationship(
            first_media + index,
            "image",
            &format!("media/{}", media.name),
            false,
        ));
    }
    rels.push_str(&relationship(
        first_media + writer.media.len(),
        "fontTable",
        "fontTable.xml",
        false,
    ));
    rels.push_str("</Relationships>");

    let mut types = String::from(concat!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#,
        r#"<Default ContentType="image/png" Extension="png"/><Default ContentType="image/jpeg" Extension="jpeg"/>"#,
        r#"<Default ContentType="image/jpeg" Extension="jpg"/><Default ContentType="image/bmp" Extension="bmp"/>"#,
        r#"<Default ContentType="image/gif" Extension="gif"/><Default ContentType="image/svg+xml" Extension="svg"/>"#,
        r#"<Default ContentType="application/vnd.openxmlformats-package.relationships+xml" Extension="rels"/>"#,
        r#"<Default ContentType="application/xml" Extension="xml"/>"#,
        r#"<Default ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont" Extension="odttf"/>"#,
    ));
    let wordprocessing = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
    for (content_type, part) in [
        (
            format!("{wordprocessing}document.main+xml"),
            "/word/document.xml",
        ),
        (format!("{wordprocessing}styles+xml"), "/word/styles.xml"),
        (
            "application/vnd.openxmlformats-package.core-properties+xml".to_owned(),
            "/docProps/core.xml",
        ),
        (
            "application/vnd.openxmlformats-officedocument.custom-properties+xml".to_owned(),
            "/docProps/custom.xml",
        ),
        (
            "application/vnd.openxmlformats-officedocument.extended-properties+xml".to_owned(),
            "/docProps/app.xml",
        ),
        (
            format!("{wordprocessing}numbering+xml"),
            "/word/numbering.xml",
        ),
        (
            format!("{wordprocessing}footnotes+xml"),
            "/word/footnotes.xml",
        ),
        (
            format!("{wordprocessing}endnotes+xml"),
            "/word/endnotes.xml",
        ),
        (
            format!("{wordprocessing}settings+xml"),
            "/word/settings.xml",
        ),
        (
            format!("{wordprocessing}fontTable+xml"),
            "/word/fontTable.xml",
        ),
        (
            "application/vnd.openxmlformats-officedocument.theme+xml".to_owned(),
            "/word/theme/theme1.xml",
        ),
    ] {
        types.push_str(&format!(
            r#"<Override ContentType="{content_type}" PartName="{part}"/>"#
        ));
    }
    for (kind, target) in parts {
        types.push_str(&format!(
            r#"<Override ContentType="{wordprocessing}{kind}+xml" PartName="/word/{target}"/>"#
        ));
    }
    types.push_str("</Types>");

    let now = escape(options.now);
    let core = format!(
        concat!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties "#,
            r#"xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" "#,
            r#"xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" "#,
            r#"xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">"#,
            r#"<dc:title>{title}</dc:title><dc:creator>NotaBene</dc:creator><cp:lastModifiedBy>Un-named</cp:lastModifiedBy>"#,
            r#"<cp:revision>1</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created>"#,
            r#"<dcterms:modified xsi:type="dcterms:W3CDTF">{now}</dcterms:modified></cp:coreProperties>"#
        ),
        title = escape(&title),
        now = now,
    );

    let numbering = NUMBERING.replace(
        "{ordered}",
        if writer.ordered_lists {
            NUMBERING_ORDERED
        } else {
            ""
        },
    );

    let mut files: Vec<(String, Vec<u8>)> = vec![
        ("[Content_Types].xml".into(), types.into_bytes()),
        ("_rels/.rels".into(), PACKAGE_RELS.into()),
        ("docProps/core.xml".into(), core.into_bytes()),
        ("docProps/app.xml".into(), APP.into()),
        ("docProps/custom.xml".into(), CUSTOM.into()),
        ("word/document.xml".into(), document.into_bytes()),
        ("word/_rels/document.xml.rels".into(), rels.into_bytes()),
        ("word/styles.xml".into(), STYLES.into()),
        ("word/numbering.xml".into(), numbering.into_bytes()),
        ("word/settings.xml".into(), SETTINGS.into()),
        ("word/fontTable.xml".into(), FONT_TABLE.into()),
        ("word/_rels/fontTable.xml.rels".into(), EMPTY_RELS.into()),
        ("word/theme/theme1.xml".into(), THEME.into()),
        (
            "word/footnotes.xml".into(),
            note_part(FOOTNOTES_OPEN, "footnote", "FootnoteReference", &footnotes).into_bytes(),
        ),
        ("word/_rels/footnotes.xml.rels".into(), EMPTY_RELS.into()),
        (
            "word/endnotes.xml".into(),
            note_part(ENDNOTES_OPEN, "endnote", "EndnoteReference", &endnotes).into_bytes(),
        ),
        ("word/_rels/endnotes.xml.rels".into(), EMPTY_RELS.into()),
    ];
    let page_footer = format!("{FOOTER_OPEN}>{FOOTER_PAGE}</w:ftr>");
    if let Some(manuscript) = manuscript {
        let running_head = if manuscript.running_head.is_empty() {
            &title
        } else {
            &manuscript.running_head
        };
        let mut head = Inline::default();
        head.run(running_head, &RunStyle::default());
        files.push((
            "word/header1.xml".into(),
            format!(
                "{HEADER_OPEN}>{}</w:hdr>",
                paragraph(r#"<w:jc w:val="center"/>"#, &head.xml)
            )
            .into_bytes(),
        ));
        files.push((
            "word/header2.xml".into(),
            format!("{HEADER_OPEN}/>").into_bytes(),
        ));
        files.push(("word/footer1.xml".into(), page_footer.into_bytes()));
        files.push((
            "word/footer2.xml".into(),
            format!("{FOOTER_OPEN}/>").into_bytes(),
        ));
        for part in ["header1", "header2", "footer1", "footer2"] {
            files.push((format!("word/_rels/{part}.xml.rels"), EMPTY_RELS.into()));
        }
    } else {
        files.push(("word/footer1.xml".into(), page_footer.into_bytes()));
        files.push(("word/_rels/footer1.xml.rels".into(), EMPTY_RELS.into()));
    }
    for media in writer.media {
        debug_assert!(!media.extension.is_empty());
        files.push((format!("word/media/{}", media.name), media.bytes));
    }
    super::zip::zip(&files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_headings_as_the_webview_did() {
        let mut state = SectionNumbers {
            chapter: 2,
            ..SectionNumbers::default()
        };
        assert_eq!(next_heading_number(&mut state, 1.0), "2.1");
        assert_eq!(next_heading_number(&mut state, 3.0), "2.1.1");
        assert_eq!(next_heading_number(&mut state, 2.0), "2.1.1");
        assert_eq!(next_heading_number(&mut state, 1.0), "2.2");
        assert_eq!(next_heading_number(&mut state, f64::NAN), "2");
        assert_eq!(next_heading_number(&mut state, 1.0), "2.1");
    }

    #[test]
    fn escapes_as_the_xml_package_did() {
        assert_eq!(
            escape("a<b>&\"'\u{1}\t\n"),
            "a&lt;b&gt;&amp;&quot;&apos;\t\n"
        );
    }
}
