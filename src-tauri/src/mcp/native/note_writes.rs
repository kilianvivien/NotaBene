//! `update_note` for a note the editor does not hold, and `create_note`.
//!
//! While a note is open its text belongs to the editor
//! (`docs/m3-coediting.md` §2), so `update_note` on the held note's title or
//! body goes to the window instead (`Write::run` decides, under the lease).
//! Everything else commits here, with an agent version, as `updateNoteCommand`
//! and `createNoteCommand` would. Arguments read as the handlers' Zod schemas
//! read them, except a `doc` that is not a NotaBene document: Zod's issues for
//! one cannot be mirrored, so it gets a single message of its own.
use notabene_core::doc::NoteDoc;
use notabene_core::markdown::{markdown_to_doc, WikiDialect};
use notabene_core::note::blocks::{apply_delta, BlockPatch};
use notabene_core::note::NewNote;
use notabene_core::unicode::js_trim;
use serde_json::{json, Map, Value};

use super::arguments::{too_many, Issues, MAX_LIST_ITEMS};
use super::filing::{edit, fail, organize_command, tag_input, DEFAULT_TAG_COLOR};
use super::task_writes::{invalid, new_id, now};
use super::{not_found, storage_error};
use crate::db::{notes, Store};
use crate::mcp::tools::{CreateNoteParams, UpdateNoteParams};

const ACTIONS: [&str; 3] = ["insert", "replace", "remove"];

/// The fields of `update_note` that change what the editor shows.
pub(crate) fn touches_text(params: &UpdateNoteParams) -> bool {
    params.title.is_some()
        || params.markdown.is_some()
        || params.doc.is_some()
        || params.prepend_markdown.is_some()
        || params.append_markdown.is_some()
        || params.patches.is_some()
}

/// A document as `NoteDocSchema` returns it, or why it is not one.
fn document(issues: &mut Issues, field: &str, doc: &Value) -> Option<Value> {
    match NoteDoc::from_value(doc.clone()) {
        Ok(parsed) => Some(serde_json::to_value(parsed).expect("a document serialises")),
        Err(error) => {
            issues.custom(
                json!([field]),
                format!("not a NotaBene document ({error}); send Markdown instead"),
            );
            None
        }
    }
}

fn markdown(source: &str) -> Value {
    serde_json::to_value(markdown_to_doc(source, WikiDialect::NotaBene, None))
        .expect("a document serialises")
}

pub(super) fn parse_update(params: &UpdateNoteParams) -> Result<Value, Value> {
    let patches = params.patches.as_deref().unwrap_or_default();
    if patches.len() > MAX_LIST_ITEMS {
        return Err(too_many(patches.len()));
    }
    let mut issues = Issues::default();
    let mut out = Map::new();
    issues.non_empty("noteId", &params.note_id);
    out.insert("noteId".into(), json!(params.note_id));
    issues.utc_datetime_at(json!(["baseUpdatedAt"]), &params.base_updated_at);
    out.insert("baseUpdatedAt".into(), json!(params.base_updated_at));
    if let Some(title) = &params.title {
        issues.length(json!(["title"]), title, 0, Some(500));
        out.insert("title".into(), json!(title));
    }
    if let Some(markdown) = &params.markdown {
        out.insert("markdown".into(), json!(markdown));
    }
    if let Some(doc) = &params.doc {
        if let Some(doc) = document(&mut issues, "doc", doc) {
            out.insert("doc".into(), doc);
        }
    }
    for (field, value) in [
        ("prependMarkdown", &params.prepend_markdown),
        ("appendMarkdown", &params.append_markdown),
    ] {
        if let Some(value) = value {
            out.insert(field.into(), json!(value));
        }
    }
    if let Some(patches) = &params.patches {
        if issues.items_between(json!(["patches"]), patches.len(), 1, 500) {
            for (index, patch) in patches.iter().enumerate() {
                let path = |field: &str| json!(["patches", index, field]);
                let fine = ACTIONS.contains(&patch.action.as_str());
                issues.choice(path("action"), &patch.action, &ACTIONS);
                // The entry's superRefine, which an invalid action skips.
                let empty = patch
                    .markdown
                    .as_deref()
                    .is_none_or(|md| js_trim(md).is_empty());
                if fine && patch.action != "remove" && empty {
                    issues.custom(
                        path("markdown"),
                        format!("{} requires markdown", patch.action),
                    );
                }
            }
        }
        out.insert("patches".into(), json!(patches));
    }
    for (field, value) in [
        ("courseId", &params.course_id),
        ("sectionId", &params.section_id),
    ] {
        if let Some(value) = value {
            out.insert(field.into(), json!(value));
        }
    }
    if let Some(archived) = params.archived {
        out.insert("archived".into(), json!(archived));
    }
    if issues.refinable() {
        let whole = params.markdown.is_some() || params.doc.is_some();
        let delta = params.prepend_markdown.is_some()
            || params.append_markdown.is_some()
            || params.patches.is_some();
        if params.markdown.is_some() && params.doc.is_some() {
            issues.custom(json!([]), "supply markdown or doc, not both".into());
        }
        if delta && whole {
            issues.custom(
                json!([]),
                "delta body edits cannot be combined with markdown or doc".into(),
            );
        }
        let changes = touches_text(params)
            || params.course_id.is_some()
            || params.section_id.is_some()
            || params.archived.is_some();
        if !changes {
            issues.custom(
                json!([]),
                "nothing to change: pass the edit itself — appendMarkdown, prependMarkdown, patches, markdown, title, or a move".into(),
            );
        }
    }
    issues.finish()?;
    Ok(Value::Object(out))
}

pub(super) fn parse_create(params: &CreateNoteParams) -> Result<Value, Value> {
    let tags = params.tags.as_deref().unwrap_or_default();
    if tags.len() > MAX_LIST_ITEMS {
        return Err(too_many(tags.len()));
    }
    let mut issues = Issues::default();
    let mut out = Map::new();
    if let Some(title) = &params.title {
        issues.length(json!(["title"]), title, 0, Some(500));
        out.insert("title".into(), json!(title));
    }
    for (field, value) in [
        ("courseId", &params.course_id),
        ("sectionId", &params.section_id),
        ("markdown", &params.markdown),
    ] {
        if let Some(value) = value {
            out.insert(field.into(), json!(value));
        }
    }
    if let Some(doc) = &params.doc {
        if let Some(doc) = document(&mut issues, "doc", doc) {
            out.insert("doc".into(), doc);
        }
    }
    if let Some(copy) = &params.copy_from {
        issues.length(json!(["copyFrom", "noteId"]), &copy.note_id, 1, None);
        issues.utc_datetime_at(json!(["copyFrom", "baseUpdatedAt"]), &copy.base_updated_at);
        out.insert("copyFrom".into(), json!(copy));
    }
    for (field, value) in [
        ("prependMarkdown", &params.prepend_markdown),
        ("appendMarkdown", &params.append_markdown),
    ] {
        if let Some(value) = value {
            out.insert(field.into(), json!(value));
        }
    }
    if let Some(tags) = &params.tags {
        out.insert("tags".into(), json!(tags));
    }
    if issues.refinable() {
        let whole = params.markdown.is_some() || params.doc.is_some();
        if params.markdown.is_some() && params.doc.is_some() {
            issues.custom(json!([]), "supply markdown or doc, not both".into());
        }
        if params.copy_from.is_some() && whole {
            issues.custom(
                json!([]),
                "copyFrom cannot be combined with markdown or doc".into(),
            );
        }
        if (params.prepend_markdown.is_some() || params.append_markdown.is_some())
            && params.copy_from.is_none()
        {
            issues.custom(
                json!([]),
                "prependMarkdown and appendMarkdown require copyFrom".into(),
            );
        }
    }
    issues.finish()?;
    Ok(Value::Object(out))
}

fn read(store: &Store, note_id: &str) -> Result<notabene_core::library::Note, Value> {
    notes::get(store, note_id)
        .map_err(storage_error)?
        .ok_or_else(|| not_found(format!("no note {note_id}")))
}

fn text<'v>(parsed: &'v Value, field: &str) -> Option<&'v str> {
    parsed.get(field).and_then(Value::as_str)
}

/// The document a parsed `update_note` would leave, or `None` when it keeps
/// the text. Shared with the card that shows the change before it is made.
pub(crate) fn next_doc(current: &Value, parsed: &Value) -> Result<Option<Value>, Value> {
    let delta = ["prependMarkdown", "appendMarkdown", "patches"]
        .iter()
        .any(|field| parsed.get(*field).is_some());
    Ok(if delta {
        let patches: Option<Vec<BlockPatch>> = parsed
            .get("patches")
            .map(|patches| serde_json::from_value(patches.clone()))
            .transpose()
            .map_err(|error| invalid(error.to_string()))?;
        let original = NoteDoc::from_value(current.clone())
            .map_err(|error| super::failure("storage_failed", &error.to_string()))?;
        let content = apply_delta(
            &original.content,
            text(parsed, "prependMarkdown"),
            text(parsed, "appendMarkdown"),
            patches.as_deref(),
        )
        .map_err(invalid)?;
        Some(json!({"type": "doc", "content": content}))
    } else if let Some(doc) = parsed.get("doc") {
        Some(doc.clone())
    } else {
        text(parsed, "markdown").map(markdown)
    })
}

/// `update_note` on a note the editor does not hold.
pub(super) fn update(store: &Store, run_id: Option<&str>, parsed: Value) -> Result<Value, Value> {
    let note_id = text(&parsed, "noteId").unwrap_or_default();
    let base = text(&parsed, "baseUpdatedAt").unwrap_or_default();
    let current = read(store, note_id)?;
    let doc = next_doc(&current.doc, &parsed)?;
    let mut patch = Map::new();
    for field in ["title", "courseId", "sectionId", "archived"] {
        if let Some(value) = parsed.get(field) {
            patch.insert(field.into(), value.clone());
        }
    }
    if let Some(doc) = doc {
        patch.insert("doc".into(), doc);
    }
    edit(store, run_id, note_id, base, Value::Object(patch)).map(|note| json!(note))
}

/// `create_note`, from Markdown, a document, or a copy of a saved revision.
pub(super) fn create(store: &Store, parsed: Value) -> Result<Value, Value> {
    let source = match parsed.get("copyFrom") {
        Some(copy) => {
            let note_id = text(copy, "noteId").unwrap_or_default();
            let base = text(copy, "baseUpdatedAt").unwrap_or_default();
            let source = read(store, note_id)?;
            if source.updated_at != base {
                return Err(fail(
                    "conflict",
                    "the note changed after it was read",
                    json!({"expectedUpdatedAt": base, "actualUpdatedAt": source.updated_at}),
                ));
            }
            Some(source)
        }
        None => None,
    };

    let mut tag_ids = match (&source, parsed.get("tags")) {
        (Some(source), None) => source.tag_ids.clone(),
        _ => Vec::new(),
    };
    for raw in parsed["tags"].as_array().into_iter().flatten() {
        let (namespace, name) = tag_input(raw.as_str().unwrap_or_default())?;
        let plan = organize_command(
            store,
            json!({"kind": "ensureTags", "tags": [{
                "id": new_id(), "namespace": namespace, "name": name, "color": DEFAULT_TAG_COLOR,
            }]}),
        )?;
        tag_ids.extend(plan.resolved.into_iter().map(|tag| tag.id));
    }

    let doc = match &source {
        Some(source) => {
            let original = NoteDoc::from_value(source.doc.clone())
                .map_err(|error| super::failure("storage_failed", &error.to_string()))?;
            let content = apply_delta(
                &original.content,
                text(&parsed, "prependMarkdown"),
                text(&parsed, "appendMarkdown"),
                None,
            )
            .map_err(invalid)?;
            Some(json!({"type": "doc", "content": content}))
        }
        None => parsed
            .get("doc")
            .cloned()
            .or_else(|| text(&parsed, "markdown").map(markdown)),
    };
    let field = |name: &str| {
        text(&parsed, name).map(str::to_owned).or_else(|| {
            let source = source.as_ref()?;
            match name {
                "title" => Some(source.title.clone()),
                "courseId" => source.course_id.clone(),
                "sectionId" => source.section_id.clone(),
                _ => None,
            }
        })
    };
    // Built field by field: an agent never chooses an id, an import key or a
    // lecture key (`CreateNoteInput`).
    let input = NewNote {
        id: new_id(),
        title: field("title"),
        doc,
        course_id: field("courseId"),
        section_id: field("sectionId"),
        tag_ids: Some(tag_ids),
        import_key: None,
        imported_at: None,
        lecture_key: None,
        created_at: None,
        updated_at: None,
    };
    let created = notes::create(store, vec![input], &now()).map_err(storage_error)?;
    created
        .into_iter()
        .next()
        .map(|note| json!(note))
        .ok_or_else(|| super::failure("storage_failed", "the note was not created"))
}
