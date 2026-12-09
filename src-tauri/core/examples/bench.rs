//! Times the core's document and Markdown work on one long note.
use std::time::Instant;
fn main() {
    // A long note's document JSON and its Markdown, e.g. from the fixtures in
    // src/lib/core: cargo run --release --example bench -- note.json note.md
    let mut paths = std::env::args().skip(1);
    let json = std::fs::read_to_string(paths.next().expect("a document JSON path")).unwrap();
    let md = std::fs::read_to_string(paths.next().expect("a Markdown path")).unwrap();
    let time = |label: &str, n: u32, f: &mut dyn FnMut()| {
        for _ in 0..5 {
            f();
        }
        let t = Instant::now();
        for _ in 0..n {
            f();
        }
        println!(
            "{label:50} {:>10.1} µs",
            t.elapsed().as_secs_f64() * 1e6 / n as f64
        );
    };
    let doc = notabene_core::doc::NoteDoc::from_json(&json).unwrap();
    time("NoteDoc::from_json (200 KB)", 50, &mut || {
        notabene_core::doc::NoteDoc::from_json(&json).unwrap();
    });
    time("serde_json::Value parse only", 50, &mut || {
        let _: serde_json::Value = serde_json::from_str(&json).unwrap();
    });
    time("flatten_doc", 50, &mut || {
        notabene_core::doc_text::flatten_doc(&doc);
    });
    time("markdown_to_doc (38 KB)", 50, &mut || {
        notabene_core::markdown::markdown_to_doc(&md, Default::default(), None);
    });
    time("doc_to_markdown", 50, &mut || {
        notabene_core::markdown::doc_to_markdown(&doc);
    });
    time("to_json", 50, &mut || {
        doc.to_json();
    });
}
