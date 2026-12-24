//! Any bytes as a document's JSON: the contract parser either refuses or
//! returns a document, and everything that reads a document reads it.
#![no_main]

use libfuzzer_sys::fuzz_target;
use notabene_core::doc::{json_depth, NoteDoc};
use notabene_core::doc_text::{derive_title, doc_has_feature, doc_stats, flatten_doc, DocFeature};
use notabene_core::markdown::doc_to_markdown;
use notabene_core::mentions::{find_mention, mention_snippet};

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    let _ = json_depth(text, 600);
    let Ok(doc) = NoteDoc::from_json(text) else {
        return;
    };
    let flat = flatten_doc(&doc);
    let _ = derive_title(&doc, "Untitled");
    let _ = doc_stats(&doc);
    for feature in [DocFeature::Image, DocFeature::Drawing, DocFeature::Table] {
        let _ = doc_has_feature(&doc, feature);
    }
    let _ = doc_to_markdown(&doc);
    // A round trip through JSON gives the same document.
    assert_eq!(NoteDoc::from_json(&doc.to_json()).ok(), Some(doc));
    if let Some(found) = find_mention(&flat, "lecture") {
        let _ = mention_snippet(&flat, found.start);
    }
});
