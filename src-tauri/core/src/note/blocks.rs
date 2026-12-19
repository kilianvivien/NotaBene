//! An agent's edit to a note's body by top-level block: Markdown before and
//! after the document, and patches indexed against a `read_note` blocks
//! response. The rules are `applyNoteBlockPatches` in
//! `src/lib/mcp/toolHandlers.ts`; `src/lib/mcp/fixtures/block-patches.json`,
//! written from it, holds this copy to them.
use std::collections::BTreeMap;

use serde::Deserialize;

use crate::doc::DocNode;
use crate::markdown::{markdown_to_doc, WikiDialect};

/// One entry of `update_note`'s `patches`.
#[derive(Debug, Clone, Deserialize)]
pub struct BlockPatch {
    pub index: usize,
    /// `insert`, `replace` or `remove`.
    pub action: String,
    pub markdown: Option<String>,
}

fn blocks(markdown: &str) -> Vec<DocNode> {
    markdown_to_doc(markdown, WikiDialect::NotaBene, None).content
}

/// The patched blocks, or the refusal the handler gives. Inserts at an index
/// land before the block there (after the last block at the end); a block
/// takes at most one replacement or removal.
pub fn apply_patches(original: &[DocNode], patches: &[BlockPatch]) -> Result<Vec<DocNode>, String> {
    let mut grouped: BTreeMap<usize, Vec<&BlockPatch>> = BTreeMap::new();
    for patch in patches {
        if patch.index > original.len() {
            return Err(format!(
                "block patch index {} is outside the note",
                patch.index
            ));
        }
        let at = grouped.entry(patch.index).or_default();
        if patch.action != "insert" && at.iter().any(|entry| entry.action != "insert") {
            return Err(format!(
                "block {} has more than one replacement or removal",
                patch.index
            ));
        }
        at.push(patch);
    }
    let mut content = Vec::with_capacity(original.len());
    for index in 0..=original.len() {
        let at = grouped.get(&index).map(Vec::as_slice).unwrap_or_default();
        for patch in at.iter().filter(|entry| entry.action == "insert") {
            content.extend(blocks(patch.markdown.as_deref().unwrap_or_default()));
        }
        let Some(block) = original.get(index) else {
            break;
        };
        match at.iter().find(|entry| entry.action != "insert") {
            None => content.push(block.clone()),
            Some(patch) if patch.action == "replace" => {
                content.extend(blocks(patch.markdown.as_deref().unwrap_or_default()))
            }
            Some(_) => {}
        }
    }
    Ok(content)
}

/// `update_note`'s body edit without resending the body: Markdown before,
/// the (patched) blocks, Markdown after. An empty string adds nothing.
pub fn apply_delta(
    original: &[DocNode],
    prepend: Option<&str>,
    append: Option<&str>,
    patches: Option<&[BlockPatch]>,
) -> Result<Vec<DocNode>, String> {
    let mut content = prepend
        .filter(|md| !md.is_empty())
        .map(blocks)
        .unwrap_or_default();
    match patches {
        Some(patches) => content.extend(apply_patches(original, patches)?),
        None => content.extend(original.iter().cloned()),
    }
    content.extend(
        append
            .filter(|md| !md.is_empty())
            .map(blocks)
            .unwrap_or_default(),
    );
    Ok(content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn block_edits_apply_as_the_handler_applies_them() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../../src/lib/mcp/fixtures/block-patches.json"
        ))
        .unwrap();
        assert!(cases.len() > 5);
        for case in cases {
            let base: Vec<DocNode> = serde_json::from_value(case["base"].clone()).unwrap();
            let edit = &case["edit"];
            let patches: Option<Vec<BlockPatch>> =
                serde_json::from_value(edit["patches"].clone()).unwrap();
            let result = apply_delta(
                &base,
                edit["prependMarkdown"].as_str(),
                edit["appendMarkdown"].as_str(),
                patches.as_deref(),
            );
            match result {
                Ok(content) => {
                    assert_eq!(
                        serde_json::to_value(content).unwrap(),
                        case["content"],
                        "{edit}"
                    )
                }
                Err(message) => assert_eq!(message, case["error"].as_str().unwrap(), "{edit}"),
            }
        }
    }
}
