//! The Markdown package: one file per note (or one for the selection), its
//! drawings and mind maps as SVG files beside it, and its pictures under
//! `assets/`.

use serde_json::{Map, Value};

use super::{
    base_name, extension_for, image_asset_ids, note_path, slug, AssetStore, ExportCourse,
    ExportFiles, ExportNote, ExportTag, FileContents, Layout,
};
use crate::doc::DocNode;
use crate::js::{string_or, stringify, stringify_object};
use crate::markdown::doc_to_markdown;

fn yaml_string(value: &str) -> String {
    stringify(&Value::String(value.to_owned()))
}

pub fn frontmatter(note: &ExportNote, courses: &[ExportCourse], tags: &[ExportTag]) -> String {
    let course = courses
        .iter()
        .find(|course| Some(&course.id) == note.course_id.as_ref())
        .map_or("", |course| course.name.as_str());
    let names: Vec<String> = tags
        .iter()
        .filter(|tag| note.tag_ids.contains(&tag.id))
        .map(|tag| match &tag.namespace {
            Some(namespace) if !namespace.is_empty() => format!("{namespace}:{}", tag.name),
            _ => tag.name.clone(),
        })
        .map(|name| yaml_string(&name))
        .collect();
    [
        "---".to_owned(),
        format!("title: {}", yaml_string(&note.title)),
        format!("course: {}", yaml_string(course)),
        format!("tags: [{}]", names.join(", ")),
        format!("created: {}", yaml_string(&note.created_at)),
        format!("updated: {}", yaml_string(&note.updated_at)),
        "---".to_owned(),
        String::new(),
    ]
    .join("\n")
}

/// `asset:{id}` → `assets/{id}.{ext}`, `id` a run of ASCII letters and digits.
fn relink_assets(markdown: &str, assets: &dyn AssetStore) -> String {
    let mut out = String::with_capacity(markdown.len());
    let mut rest = markdown;
    while let Some(at) = rest.find("asset:") {
        let after = &rest[at + 6..];
        let id_len = after.bytes().take_while(u8::is_ascii_alphanumeric).count();
        out.push_str(&rest[..at]);
        if id_len == 0 {
            out.push_str("asset:");
        } else {
            let id = &after[..id_len];
            let mime = assets
                .mime(id)
                .unwrap_or_else(|| "application/octet-stream".to_owned());
            out.push_str(&format!("assets/{id}.{}", extension_for(&mime)));
        }
        rest = &after[id_len..];
    }
    out.push_str(rest);
    out
}

pub(super) fn drawing_svg(node: &DocNode) -> Option<&str> {
    match node.kind.as_str() {
        "drawing" | "mindMap" => node
            .attrs
            .as_ref()?
            .get("svg")?
            .as_str()
            .filter(|svg| !svg.is_empty()),
        _ => None,
    }
}

/// A note's Markdown, with each top-level drawing and mind map written out
/// as an SVG file and linked rather than inlined: a hundred kilobytes of XML
/// in the middle of a lecture note is not readable Markdown.
pub fn markdown_body(
    note: &ExportNote,
    assets: &dyn AssetStore,
) -> (String, Vec<(String, String)>) {
    let mut drawings = Vec::new();
    let mut markdown = doc_to_markdown(&note.doc);
    for (index, node) in note.doc.content.iter().enumerate() {
        let Some(svg) = drawing_svg(node) else {
            continue;
        };
        let mind_map = node.kind == "mindMap";
        let empty = Map::new();
        let attrs = node.attrs.as_ref().unwrap_or(&empty);
        let kind = if mind_map { "mind-map" } else { "drawing" };
        let path = format!(
            "assets/{kind}-{}-{}.svg",
            slug(&note.title, &note.id),
            index + 1
        );
        drawings.push((path.clone(), svg.to_owned()));
        let label = if mind_map { "Mind map" } else { "Drawing" };
        let stored = format!(
            "```notabene-{}\n{}\n```",
            if mind_map { "mindmap" } else { "drawing" },
            stringify_object(attrs)
        );
        let link = format!("![{}]({path})", string_or(attrs.get("title"), label));
        markdown = markdown.replacen(&stored, &link, 1);
    }
    (relink_assets(&markdown, assets), drawings)
}

pub fn export_markdown(
    notes: &[ExportNote],
    courses: &[ExportCourse],
    tags: &[ExportTag],
    assets: &dyn AssetStore,
    layout: Layout,
) -> ExportFiles {
    let mut files = ExportFiles::default();
    let mut combined = Vec::new();
    for note in notes {
        let (markdown, drawings) = markdown_body(note, assets);
        let text = format!("{}{markdown}\n", frontmatter(note, courses, tags));
        match layout {
            Layout::Combined => {
                let title = if note.title.is_empty() {
                    "Untitled note"
                } else {
                    &note.title
                };
                combined.push(format!("# {title}\n\n{text}"));
            }
            Layout::Separate => {
                files.set(
                    note_path(note, courses, "md"),
                    FileContents::Bytes(text.into_bytes()),
                );
            }
        }
        for (path, svg) in drawings {
            files.set(path, FileContents::Bytes(svg.into_bytes()));
        }
    }
    if layout == Layout::Combined {
        files.set(
            format!("{}.md", base_name(notes)),
            FileContents::Bytes(combined.join("\n\n---\n\n").into_bytes()),
        );
    }
    for id in image_asset_ids(notes.iter().map(|note| &note.doc)) {
        if let Some(mime) = assets.mime(&id) {
            files.set(
                format!("assets/{id}.{}", extension_for(&mime)),
                FileContents::Asset(id),
            );
        }
    }
    files
}
