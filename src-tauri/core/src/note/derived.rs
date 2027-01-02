//! What a document contributes to the library beside its text: the `has:`
//! search filters and the tasks it mentions. The store derives both again on
//! every save, and a save tells the webview whether either moved.

/// Walk the document once for the denormalised `has_*` flags.
pub fn doc_features(doc: &serde_json::Value) -> (bool, bool, bool) {
    fn walk(node: &serde_json::Value, flags: &mut (bool, bool, bool)) {
        if let Some(kind) = node.get("type").and_then(|value| value.as_str()) {
            match kind {
                "image" => flags.0 = true,
                "drawing" | "excalidraw" => flags.1 = true,
                "table" => flags.2 = true,
                _ => {}
            }
        }
        if let Some(children) = node.get("content").and_then(|value| value.as_array()) {
            for child in children {
                walk(child, flags);
            }
        }
    }

    let mut flags = (false, false, false);
    walk(doc, &mut flags);
    flags
}

pub fn mentioned_task_ids(doc: &serde_json::Value) -> Vec<String> {
    fn walk(node: &serde_json::Value, found: &mut Vec<String>) {
        if node.get("type").and_then(|value| value.as_str()) == Some("taskRef") {
            if let Some(task_id) = node
                .get("attrs")
                .and_then(|attrs| attrs.get("taskId"))
                .and_then(|value| value.as_str())
                .filter(|value| !value.is_empty())
            {
                let task_id = task_id.to_owned();
                if !found.contains(&task_id) {
                    found.push(task_id);
                }
            }
        }
        if let Some(children) = node.get("content").and_then(|value| value.as_array()) {
            for child in children {
                walk(child, found);
            }
        }
    }

    let mut found = Vec::new();
    walk(doc, &mut found);
    found
}
