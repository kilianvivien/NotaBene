//! The read_note wire projection. Keep raw document JSON for lossless edits.
use std::collections::HashMap;

use notabene_core::{doc::NoteDoc, markdown::doc_to_markdown, unicode::js_trim};
use serde_json::{json, Value};

use super::{storage_error, validate_issues};
use crate::db::{notes, Store};
use crate::mcp::tools::ReadNoteParams;

pub(super) fn read(store: &Store, params: ReadNoteParams) -> Result<Value, Value> {
    let format = params.format.as_deref().unwrap_or("both");
    let mut issues = Vec::new();
    if params.note_id.is_empty() {
        issues.push(json!({
            "origin":"string", "code":"too_small", "minimum":1, "inclusive":true,
            "path":["noteId"], "message":"Too small: expected string to have >=1 characters"
        }));
    }
    if !matches!(format, "json" | "markdown" | "blocks" | "both") {
        issues.push(json!({
            "code":"invalid_value", "values":["json","markdown","blocks","both"],
            "path":["format"], "message":r#"Invalid option: expected one of "json"|"markdown"|"blocks"|"both""#
        }));
    }
    validate_issues(issues)?;

    let notes::NoteDetails { note, course, tags } = notes::get_details(store, &params.note_id)
        .map_err(storage_error)?
        .ok_or_else(|| json!({
            "code":"not_found", "message":format!("no note {}", params.note_id), "recoverable":true
        }))?;
    let mut result = json!({
        "id": note.id, "title": note.title, "updatedAt": note.updated_at,
        "course": course, "tags": tags, "courseId": note.course_id,
        "sectionId": note.section_id, "tagIds": note.tag_ids,
    });
    result["images"] = Value::Array(images(&note.doc));
    if format == "json" {
        result["doc"] = note.doc;
        return Ok(result);
    }
    if format == "both" {
        result["doc"] = note.doc.clone();
    }
    let doc = NoteDoc::from_value(note.doc)
        .map_err(|err| super::failure("storage_failed", &err.to_string()))?;
    if format == "blocks" {
        // Patch indexes refer to the original top-level nodes, even empty
        // paragraphs. Each block has its own footnote numbering and definitions.
        result["blocks"] = Value::Array(
            doc.content
                .into_iter()
                .enumerate()
                .map(|(index, node)| {
                    let block = NoteDoc {
                        attrs: None,
                        content: vec![node],
                    };
                    json!({"index":index, "markdown":js_trim(&doc_to_markdown(&block))})
                })
                .collect(),
        );
    } else {
        result["markdown"] = Value::String(doc_to_markdown(&doc));
    }
    Ok(result)
}

fn images(doc: &Value) -> Vec<Value> {
    let mut images = Vec::new();
    let mut counts = HashMap::new();
    let mut stack = vec![doc];
    while let Some(node) = stack.pop() {
        if node["type"] == "image" {
            let attrs = &node["attrs"];
            if let Some(id) = attrs["assetId"].as_str() {
                let occurrence = counts.entry(id).or_insert(0usize);
                images.push(json!({
                    "assetId": id, "occurrence": *occurrence,
                    "caption": attrs["caption"].as_str().unwrap_or_default(),
                    "alt": attrs["alt"].as_str().unwrap_or_default(),
                }));
                *occurrence += 1;
            }
        }
        if let Some(children) = node["content"].as_array() {
            stack.extend(children.iter().rev());
        }
    }
    images
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{model::Tag, organization};
    use crate::mcp::native::Read;

    fn request(id: &str, format: Option<&str>) -> Read {
        Read::Note(ReadNoteParams {
            note_id: id.into(),
            format: format.map(String::from),
        })
    }

    #[tokio::test]
    async fn all_formats_match_the_shared_agent_fixture_without_a_window() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../src/lib/mcp/fixtures/read-note.json"
        ))
        .unwrap();
        let now = "2026-12-15T12:00:00.000Z";
        let course = serde_json::from_value(json!({
            "id":"c", "name":"Physics", "color":"#123456", "icon":"book",
            "order":0, "archived":false, "createdAt":now, "updatedAt":now
        }))
        .unwrap();
        organization::upsert_course(&store, &course).unwrap();
        organization::upsert_section(
            &store,
            &serde_json::from_value(json!({
                "id":"s","courseId":"c","name":"Week one","order":0
            }))
            .unwrap(),
        )
        .unwrap();
        // The same label can occur in two namespaces, in a different order than tag IDs.
        for (id, name, namespace) in [
            ("z", "Apple", Some("topic")),
            ("a", "Zebra", None),
            ("b", "Apple", None),
            ("c", "Unrelated", None),
        ] {
            organization::upsert_tag(
                &store,
                &Tag {
                    id: id.into(),
                    name: name.into(),
                    namespace: namespace.map(String::from),
                    color: "#123456".into(),
                },
            )
            .unwrap();
        }
        let input = serde_json::from_value(json!({
            "id":"n", "title":"Lecture", "doc":fixture["doc"],
            "courseId":"c", "sectionId":"s", "tagIds":["a","b","z"]
        }))
        .unwrap();
        notes::create(&store, vec![input], now).unwrap();
        let stored = notes::get(&store, "n").unwrap().unwrap();
        let tags: Vec<_> = organization::list_tags(&store)
            .unwrap()
            .into_iter()
            .filter(|tag| stored.tag_ids.contains(&tag.id))
            .collect();
        assert_eq!(tags.len(), 3);
        let metadata = json!({
            "id":"n","title":"Lecture","updatedAt":now,"images":fixture["images"],
            "course":course,"courseId":"c","sectionId":"s","tagIds":stored.tag_ids,"tags":tags
        });
        for format in [
            None,
            Some("both"),
            Some("json"),
            Some("markdown"),
            Some("blocks"),
        ] {
            let read = request("n", format);
            assert_eq!(read.method(), "read_note");
            assert_eq!(read.note_id(), Some("n"));
            let actual = read.run(store.clone()).await.unwrap();
            let mut expected = metadata.clone();
            for key in match format {
                Some("json") => vec!["doc"],
                Some("markdown") => vec!["markdown"],
                Some("blocks") => vec!["blocks"],
                _ => vec!["doc", "markdown"],
            } {
                expected[key] = fixture[key].clone();
            }
            assert_eq!(actual, expected, "{format:?}");
        }
    }

    #[tokio::test]
    async fn validation_precedes_lookup_and_missing_notes_are_recoverable() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
        let error = request("", Some("html"))
            .run(store.clone())
            .await
            .unwrap_err();
        assert_eq!(error["code"], "invalid_input");
        assert_eq!(error["recoverable"], true);
        assert_eq!(error["details"][0]["path"], json!(["noteId"]));
        assert_eq!(error["details"][1]["path"], json!(["format"]));
        assert_eq!(
            request("missing", None).run(store).await.unwrap_err(),
            json!({
                "code":"not_found","recoverable":true,"message":"no note missing"
            })
        );
    }
}
