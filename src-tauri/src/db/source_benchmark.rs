//! Opt-in, on-disk workload. It never opens the installed app's library.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::{atomic::AtomicBool, Arc};
use std::time::Instant;

use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::location::{ASSETS_DIR, DATABASE_FILE};
use super::{
    assets, journal,
    model::{Asset, Attachment, Note},
    notes, transfer, Store,
};

const DATE: &str = "2026-11-30T08:00:00.000Z";
const PAGE_COUNT: usize = 200;
const PDF_COUNT: usize = 6;
const NOTE_COUNT: usize = 1500;

pub(super) fn noise(seed: u32, bytes: &mut [u8]) {
    let mut state = seed;
    for byte in bytes {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        *byte = state as u8;
    }
}

pub(super) fn pdf_object(pdf: &mut Vec<u8>, offsets: &mut Vec<usize>, content: impl AsRef<[u8]>) {
    let number = offsets.len();
    offsets.push(pdf.len());
    writeln!(pdf, "{number} 0 obj").unwrap();
    pdf.extend_from_slice(content.as_ref());
    pdf.extend_from_slice(b"\nendobj\n");
}

fn source_pdf(seed: usize) -> Vec<u8> {
    deck_pdf(seed, PAGE_COUNT, 256)
}

/// A slide deck: `page_count` pages, each one `side`-pixel noise image, so
/// the file is about `page_count * side * side * 3` bytes, as a deck of
/// photographed slides is.
pub(super) fn deck_pdf(seed: usize, page_count: usize, side: usize) -> Vec<u8> {
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![0];
    pdf_object(&mut pdf, &mut offsets, "<< /Type /Catalog /Pages 2 0 R >>");
    let pages = (0..page_count)
        .map(|index| format!("{} 0 R", 3 + index))
        .collect::<Vec<_>>()
        .join(" ");
    pdf_object(
        &mut pdf,
        &mut offsets,
        format!("<< /Type /Pages /Count {page_count} /Kids [{pages}] >>"),
    );
    for index in 0..page_count {
        let image = 3 + page_count + index * 2;
        pdf_object(&mut pdf, &mut offsets, format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 360] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /XObject << /Im {image} 0 R >> >> /Contents {} 0 R >>", image + 1,
        ));
    }
    // The reader checks the page tree when opening. Keep its dictionaries
    // together, as a deck written by a PDF exporter can be arranged.
    let mut pixels = vec![0; side * side * 3];
    for index in 0..page_count {
        noise((seed * page_count + index + 1) as u32, &mut pixels);
        let mut image = format!("<< /Type /XObject /Subtype /Image /Width {side} /Height {side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length {} >>\nstream\n", pixels.len()).into_bytes();
        image.extend_from_slice(&pixels);
        image.extend_from_slice(b"\nendstream");
        pdf_object(&mut pdf, &mut offsets, image);
        let draw = format!("q 360 0 0 360 0 0 cm /Im Do Q BT /F1 14 Tf 12 20 Td (Seminar{seed} topic{index}) Tj ET");
        pdf_object(
            &mut pdf,
            &mut offsets,
            format!("<< /Length {} >>\nstream\n{draw}\nendstream", draw.len()),
        );
    }
    let start = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", offsets.len()).unwrap();
    for offset in &offsets[1..] {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF",
        offsets.len()
    )
    .unwrap();
    pdf
}

pub(super) fn fixture_asset(store: &Store, root: &Path, bytes: &[u8], mime: &str) -> Asset {
    let id = format!("{:x}", Sha256::digest(bytes));
    let parent = root.join(&id[..2]);
    fs::create_dir_all(&parent).unwrap();
    fs::write(parent.join(&id), bytes).unwrap();
    let asset = Asset {
        id,
        mime: mime.into(),
        bytes: bytes.len() as i64,
        width: None,
        height: None,
        created_at: DATE.into(),
    };
    assets::upsert_asset(store, &asset).unwrap();
    asset
}

fn fixture_note(index: usize, content: Vec<Value>, plain_text: String) -> Note {
    Note {
        id: format!("bench-{index}"),
        title: format!("Source benchmark {index}"),
        doc: json!({"type": "doc", "content": content}),
        plain_text,
        updated_at: DATE.into(),
        created_at: DATE.into(),
        course_id: None,
        section_id: None,
        tag_ids: Vec::new(),
        pinned: false,
        archived: false,
        trashed_at: None,
        order: index as i64,
        import_key: None,
        imported_at: None,
        lecture_key: None,
    }
}

pub(super) fn paragraph(text: &str) -> Value {
    json!({"type":"paragraph", "content":[{"type":"text", "text":text}]})
}

fn seed(store: &Store, root: &Path) -> (Vec<Asset>, Asset, Note) {
    // Small, valid BMPs with distinct pixels; the image-heavy note embeds all 20.
    let images: Vec<_> = (1..=20)
        .map(|seed| {
            let mut image = vec![0u8; 54 + 256 * 256 * 3];
            image[..2].copy_from_slice(b"BM");
            let length = image.len() as u32;
            for (at, value) in [(2, length), (10, 54), (14, 40), (18, 256), (22, 256)] {
                image[at..at + 4].copy_from_slice(&value.to_le_bytes());
            }
            image[26] = 1;
            image[28] = 24;
            noise(seed, &mut image[54..]);
            fixture_asset(store, root, &image, "image/bmp")
        })
        .collect();
    let image_note = fixture_note(0, images.iter().map(|asset| json!({"type":"image", "attrs":{"assetId":asset.id,"alt":"Benchmark image"}})).collect(), "Benchmark image".into());
    let words = "student source lecture evidence annotation ".repeat(10);
    let long_note = fixture_note(
        1,
        vec![paragraph(words.trim()); 600],
        vec![words.trim(); 600].join("\n"),
    );
    let mut notes = vec![image_note.clone(), long_note.clone()];
    for index in 2..NOTE_COUNT {
        notes.push(fixture_note(
            index,
            vec![paragraph("Synthetic course notes")],
            "Synthetic course notes".into(),
        ));
    }
    notes::upsert_many(store, &notes).unwrap();
    let decks: Vec<_> = (0..PDF_COUNT)
        .map(|index| {
            let asset = fixture_asset(store, root, &source_pdf(index), "application/pdf");
            assets::upsert_attachment(
                store,
                &Attachment {
                    id: format!("bench-deck-{index}"),
                    note_id: image_note.id.clone(),
                    asset_id: asset.id.clone(),
                    name: format!("Benchmark deck {}.pdf", index + 1),
                    created_at: DATE.into(),
                    annotations: vec![],
                    url: None,
                    fetched_at: None,
                    imported_annotation_keys: vec![],
                },
            )
            .unwrap();
            asset
        })
        .collect();
    (images, decks.into_iter().next().unwrap(), long_note)
}

fn old_payload(root: &Path, asset: &Asset) -> String {
    base64::engine::general_purpose::STANDARD
        .encode(fs::read(root.join(&asset.id[..2]).join(&asset.id)).unwrap())
}

#[test]
#[ignore = "developer benchmark; writes hundreds of MB to a private temporary directory"]
fn source_library_benchmark() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("library");
    let asset_root = root.join(ASSETS_DIR);
    let store = Store::open(&root.join(DATABASE_FILE), Arc::new(AtomicBool::new(false))).unwrap();
    let (images, pdf, mut note) = seed(&store, &asset_root);
    let pdf_path = asset_root.join(&pdf.id[..2]).join(&pdf.id);
    eprintln!("PDF: {} ({} bytes)", pdf_path.display(), pdf.bytes);
    let started = Instant::now();
    let bytes = old_payload(&asset_root, &pdf).len();
    eprintln!(
        "PDF whole-file read and base64: {:?}, {bytes} IPC bytes",
        started.elapsed()
    );

    let started = Instant::now();
    let open = notes::get(&store, "bench-0").unwrap().unwrap();
    assert_eq!(open.doc["content"].as_array().unwrap().len(), 20);
    let loaded: usize = images
        .iter()
        .map(|asset| old_payload(&asset_root, asset).len())
        .sum();
    eprintln!(
        "Open note and read its 20 images: {:?}, {loaded} IPC bytes",
        started.elapsed()
    );

    let started = Instant::now();
    let mut journal_time = std::time::Duration::ZERO;
    for index in 1..=20 {
        let previous = note.updated_at.clone();
        let edited = format!("Edited paragraph {index}");
        note.doc["content"][0] = paragraph(&edited);
        note.plain_text = format!("{edited}\n{}", note.plain_text.split_once('\n').unwrap().1);
        note.updated_at = format!("2026-11-30T08:00:{index:02}.000Z");
        let journal_start = Instant::now();
        journal::write(
            &store,
            &journal::JournalEntry {
                note_id: note.id.clone(),
                doc: note.doc.clone(),
                title: note.title.clone(),
                written_at: note.updated_at.clone(),
            },
        )
        .unwrap();
        journal_time += journal_start.elapsed();
        assert!(notes::upsert_if_unchanged(&store, &note, &previous).unwrap());
    }
    eprintln!(
        "30,000-word edits, 20 cycles: journal {:?}, durable write {:?}",
        journal_time / 20,
        (started.elapsed() - journal_time) / 20
    );
    assert!(journal::pending(&store).unwrap().is_empty());

    let started = Instant::now();
    for index in 1..=20 {
        let previous = note.updated_at.clone();
        note.doc["content"][0]["content"][0]["marks"] = json!([{
            "type": if index % 2 == 0 { "bold" } else { "italic" }
        }]);
        note.updated_at = format!("2026-11-30T08:01:{index:02}.000Z");
        assert!(notes::upsert_if_unchanged(&store, &note, &previous).unwrap());
    }
    eprintln!(
        "30,000-word formatting edits, durable write: {:?}",
        started.elapsed() / 20
    );

    let library = transfer::export_library(&store).unwrap();
    let target = temp.path().join("source.notabene-backup");
    let asset_bytes: i64 = library.assets.iter().map(|asset| asset.bytes).sum();
    let started = Instant::now();
    if std::env::var_os("NB_BENCH_LEGACY").is_some() {
        // Measure just the payload that crossed IPC and was retained before
        // the old JS compression pass. The webview/worker also made copies.
        let payload: Vec<_> = library
            .assets
            .iter()
            .map(|asset| old_payload(&asset_root, asset))
            .collect();
        let encoded: usize = payload.iter().map(String::len).sum();
        eprintln!("Legacy backup asset transport: {:?}, {encoded} base64 bytes from {asset_bytes} file bytes", started.elapsed());
    } else {
        assert!(crate::backup::write_archive(
            &library,
            &asset_root,
            &target,
            &crate::backup::Job::silent()
        )
        .unwrap()
        .is_empty());
        eprintln!("Streamed backup and read-back: {:?}, {asset_bytes} asset bytes, {} archive bytes, 0 asset IPC bytes", started.elapsed(), fs::metadata(&target).unwrap().len());
    }
    if std::env::var_os("NB_BENCH_KEEP").is_some() {
        eprintln!("Kept fixture: {}", temp.keep().display());
    }
}
