//! Interactive renderers remain in the window. Ordinary exports go directly
//! from the store to the same atomic writer as the desktop Save panel.
use super::{arguments::Issues, not_found, storage_error, task_writes::invalid};
use crate::{
    db::{location::LibraryAccess, Store},
    grants::Grants,
    mcp::tools::ExportNotesParams,
    note_export, storage,
};
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, Manager};

pub(crate) fn parse(p: &ExportNotesParams) -> Result<Value, Value> {
    let mut issues = Issues::default();
    if issues.items_between(json!(["noteIds"]), p.note_ids.len(), 1, 500) {
        for (i, id) in p.note_ids.iter().enumerate() {
            issues.length(json!(["noteIds", i]), id, 1, None);
        }
    }
    issues.choice(
        json!(["format"]),
        &p.format,
        &["markdown", "html", "pdf", "docx"],
    );
    if let Some(name) = &p.file_name {
        issues.length(json!(["fileName"]), name, 1, Some(200));
    }
    issues.non_empty_if_present("destination", p.destination.as_deref());
    let layout = p.layout.as_deref().unwrap_or("combined");
    issues.choice(json!(["layout"]), layout, &["combined", "separate"]);
    issues.finish()?;
    let mut parsed = json!(p);
    parsed["layout"] = json!(layout);
    parsed["includeToc"] = json!(p.include_toc.unwrap_or(true));
    Ok(parsed)
}

pub(crate) fn filename(p: &ExportNotesParams) -> Result<&str, Value> {
    if p.destination.is_some() {
        return Err(invalid("destination is no longer accepted; pass fileName to write inside Downloads/NotaBene exports".into()));
    }
    let name = p
        .file_name
        .as_deref()
        .ok_or_else(|| invalid("fileName is required".into()))?;
    if name.contains(['/', '\\']) || matches!(name, "." | "..") || name.contains('\0') {
        return Err(invalid("fileName must not contain a path separator".into()));
    }
    Ok(name)
}

pub(crate) fn run(
    app: AppHandle,
    store: Store,
    p: ExportNotesParams,
) -> Result<Option<Value>, Value> {
    let parsed = parse(&p)?;
    let name = filename(&p)?;
    if p.format == "pdf" {
        return Ok(None);
    }
    let options =
        serde_json::from_value(parsed).map_err(|e: serde_json::Error| invalid(e.to_string()))?;
    let root = app.state::<LibraryAccess>().assets_path();
    let dir = storage::exports_dir(app.clone()).map_err(storage_error)?;
    let dir = Path::new(&dir);
    let path = dir.join(name);
    let target = app
        .state::<Grants>()
        .writable(&app, &path)
        .map_err(|e| super::failure("storage_failed", &e))?;
    // A grant elsewhere must never let a symlink escape the MCP folder.
    if target.parent()
        != Some(
            dir.canonicalize()
                .map_err(|e| super::failure("storage_failed", &e.to_string()))?
                .as_path(),
        )
        || path.is_symlink()
    {
        return Err(invalid(
            "fileName must name a file inside Downloads/NotaBene exports".into(),
        ));
    }
    match note_export::export_for_agent(&store, &root, &p.note_ids, options, &target)
        .map_err(storage_error)?
    {
        note_export::AgentExport::Empty => Err(not_found("No notes selected for export".into())),
        note_export::AgentExport::Math => Ok(None),
        note_export::AgentExport::Written => Ok(Some(json!(path))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn contract_and_destination() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../src/lib/mcp/fixtures/tool-arguments.json"
        ))
        .unwrap();
        for case in cases.iter().filter(|v| v["tool"] == "export_notes") {
            let params = serde_json::from_value(case["args"].clone()).unwrap();
            let result = parse(&params);
            if case["error"].is_null() {
                assert_eq!(result.unwrap(), case["value"]);
            } else {
                assert_eq!(result.unwrap_err(), case["error"]);
            }
        }
        for name in ["..", ".", "../note", "a/b", "a\\b", "bad\0name"] {
            let p =
                serde_json::from_value(json!({"noteIds":["n"],"format":"html","fileName":name}))
                    .unwrap();
            assert!(filename(&p).is_err());
        }
    }
}
