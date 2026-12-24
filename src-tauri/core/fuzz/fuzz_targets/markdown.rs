//! Any text through the Markdown reader, both dialects, and what it reads
//! back out through the writer and the reader again: no panic, and a
//! document the contract accepts.
#![no_main]

use libfuzzer_sys::fuzz_target;
use notabene_core::doc::NoteDoc;
use notabene_core::markdown::{doc_to_markdown, markdown_to_doc, ResolvedLink, WikiDialect};

fuzz_target!(|data: &[u8]| {
    // Bounded like the importers bound a file: the inline scan is quadratic
    // at worst, as the regex it mirrors is, and that is a size question.
    if data.len() > 64 * 1024 {
        return;
    }
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    let mut resolve = |target: &str| ResolvedLink {
        title: target.chars().rev().collect(),
        note_id: (target.len() % 2 == 0).then(|| "id".to_owned()),
    };
    for (dialect, resolver) in [
        (WikiDialect::NotaBene, false),
        (WikiDialect::Obsidian, false),
        (WikiDialect::Obsidian, true),
    ] {
        let doc = if resolver {
            markdown_to_doc(text, dialect, Some(&mut resolve))
        } else {
            markdown_to_doc(text, dialect, None)
        };
        // What the reader builds must satisfy the contract it feeds.
        let json = doc.to_json();
        NoteDoc::from_json(&json).expect("the reader's output is a valid document");
        let written = doc_to_markdown(&doc);
        let _ = markdown_to_doc(&written, dialect, None);
    }
});
