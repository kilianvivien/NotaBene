//! Times the Markdown reader on every file in a directory; prints the slowest.
use notabene_core::markdown::{markdown_to_doc, WikiDialect};
use std::time::Instant;
fn main() {
    let dir = std::env::args().nth(1).expect("dir");
    let mut rows = vec![];
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let start = Instant::now();
        let _ = markdown_to_doc(&text, WikiDialect::Obsidian, None);
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        rows.push((
            ms / (text.len().max(1) as f64 / 1024.0),
            ms,
            text.len(),
            path,
        ));
    }
    rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    for r in rows.iter().take(5) {
        println!("{:.3} ms/KB {:.2} ms {} B {}", r.0, r.1, r.2, r.3.display());
    }
}
