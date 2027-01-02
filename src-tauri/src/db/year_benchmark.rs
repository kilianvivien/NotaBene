//! A year's library (plan §6 item 0): the fixture 1.7 is judged against.
//!
//! An opt-in, ignored test. It writes a whole library to a throwaway location
//! -- never the owner's -- and times the reads and byte movement that happen
//! in Rust. The rows that happen in the webview (note switch, first sound,
//! graph settled, keystroke, harvest, import, export) are `notabene-*`
//! Performance entries, read in the Tauri build opened on this fixture.
//!
//! ```text
//! NB_YEAR_LIBRARY=~/NotaBene-year cargo test --lib year_library -- --ignored --nocapture
//! ```
//!
//! `NB_YEAR_LIBRARY` keeps the library at that path (it must not exist yet);
//! without it the library is written to a temporary directory and removed.
//! Default: 1,500 notes for the graph. Set `NB_YEAR_NOTES=10000` for search.
//! Algèbre linéaire — lecture 1 is the 4,000-word switch target in both.
//! `NB_YEAR_RECORDINGS` sets the number of recordings (default 120). They are
//! real AAC of real length, encoded with `afconvert`, so they are only written
//! on a Mac; elsewhere the count is reported as 0.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{atomic::AtomicBool, Arc};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::location::{ASSETS_DIR, DATABASE_FILE};
use super::model::{Asset, Attachment, Course, Note, NoteQuery, Section, Tag, Task};
use super::source_benchmark::{deck_pdf, fixture_asset, noise, paragraph};
use super::{assets, graph, notes, organization, tasks, transfer, vocabulary, Store};

const COURSES: usize = 8;
const WEEKS: usize = 15;
const GRAPH_NOTES: usize = 1_500;
const SEARCH_NOTES: usize = 10_000;
const SWITCH_NOTE: usize = 1;
const SWITCH_WORDS: usize = 4_000;
const LINKS_PER_NOTE: usize = 2;
const TAGS: usize = 200;
const TASKS: usize = 600;
const PDFS: usize = 300;
const IMAGES: usize = 2_000;
/// The note a switch to is measured: 20 photographed boards.
const IMAGE_NOTE_IMAGES: usize = 20;
const LONG_NOTE_WORDS: usize = 30_000;
const DEFAULT_RECORDINGS: usize = 120;
const DATE: &str = "2026-09-01T08:00:00.000Z";

const COURSE_NAMES: [&str; COURSES] = [
    "Analyse",
    "Algèbre linéaire",
    "Microéconomie",
    "Histoire moderne",
    "Biologie cellulaire",
    "Droit constitutionnel",
    "Chimie organique",
    "Statistiques",
];

/// Common words plus a per-course vocabulary, so the harvest has terms to
/// find and the mention scan has titles to match, as a real course does.
const COMMON: &[&str] = &[
    "the",
    "of",
    "and",
    "a",
    "to",
    "in",
    "is",
    "that",
    "for",
    "it",
    "as",
    "with",
    "on",
    "this",
    "by",
    "which",
    "are",
    "be",
    "from",
    "an",
    "we",
    "can",
    "when",
    "then",
    "lecture",
    "example",
    "definition",
    "result",
    "because",
    "however",
    "therefore",
    "note",
    "see",
    "proof",
    "case",
    "first",
    "second",
    "following",
    "important",
];

struct Rng(u32);

impl Rng {
    fn next(&mut self) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0
    }

    fn below(&mut self, bound: usize) -> usize {
        self.next() as usize % bound.max(1)
    }
}

fn course_terms(course: usize) -> Vec<String> {
    let stems = [
        "theorem",
        "lemma",
        "operator",
        "equilibrium",
        "elasticity",
        "treaty",
        "mitosis",
        "enzyme",
        "amendment",
        "reagent",
        "variance",
        "estimator",
        "manifold",
        "kernel",
        "eigenvalue",
        "monopoly",
        "revolution",
        "membrane",
    ];
    (0..300)
        .map(|index| format!("{}{}", stems[(course + index) % stems.len()], index))
        .collect()
}

fn sentence(rng: &mut Rng, terms: &[String], words: usize) -> String {
    let mut out = Vec::with_capacity(words);
    for _ in 0..words {
        if rng.below(6) == 0 {
            out.push(terms[rng.below(terms.len())].clone());
        } else {
            out.push(COMMON[rng.below(COMMON.len())].to_string());
        }
    }
    let mut text = out.join(" ");
    text.push('.');
    text
}

/// Paragraphs of about `words` words, and their plain text.
fn body(rng: &mut Rng, terms: &[String], words: usize) -> (Vec<Value>, String) {
    let mut content = Vec::new();
    let mut plain = Vec::new();
    let mut written = 0;
    while written < words {
        let length = 40 + rng.below(80);
        let text = sentence(rng, terms, length);
        content.push(paragraph(&text));
        plain.push(text);
        written += length;
    }
    (content, plain.join("\n"))
}

fn bmp(seed: u32, width: usize, height: usize) -> Vec<u8> {
    let row = (width * 3).div_ceil(4) * 4;
    let mut image = vec![0u8; 54 + row * height];
    image[..2].copy_from_slice(b"BM");
    let length = image.len() as u32;
    for (at, value) in [
        (2, length),
        (10, 54),
        (14, 40),
        (18, width as u32),
        (22, height as u32),
    ] {
        image[at..at + 4].copy_from_slice(&value.to_le_bytes());
    }
    image[26] = 1;
    image[28] = 24;
    noise(seed, &mut image[54..]);
    image
}

fn attachment(id: String, note_id: &str, asset: &Asset, name: String) -> Attachment {
    Attachment {
        id,
        note_id: note_id.into(),
        asset_id: asset.id.clone(),
        name,
        created_at: DATE.into(),
        annotations: vec![],
        url: None,
        fetched_at: None,
        imported_annotation_keys: vec![],
    }
}

/// A lecture of `minutes`, encoded as the recorder's Standard quality writes
/// it (64 kb/s AAC at 48 kHz). Generated at 16 kHz to keep the scratch WAV
/// small; afconvert refuses 64 kb/s AAC at 16 kHz ('!dat'), so the encode
/// resamples. Distinct noise per seed, so every
/// recording is its own asset, as it is in a real year.
fn recording(scratch: &Path, seed: u32, minutes: usize) -> Option<Vec<u8>> {
    let afconvert = Path::new("/usr/bin/afconvert");
    if !afconvert.exists() {
        return None;
    }
    let samples = minutes * 60 * 16_000;
    let wav = scratch.join(format!("lecture-{seed}.wav"));
    let m4a = scratch.join(format!("lecture-{seed}.m4a"));
    {
        let mut file = std::io::BufWriter::new(fs::File::create(&wav).unwrap());
        crate::asr::audio::write_wav_header(&mut file, samples as u64).unwrap();
        // Quiet noise under a slow tone: speech-like enough that AAC spends
        // its whole bit rate, which silence would not.
        let mut chunk = vec![0u8; 32_000];
        let mut phase = 0f32;
        let mut written = 0;
        let mut rng = Rng(seed.wrapping_mul(2_654_435_761).max(1));
        while written < samples {
            for pair in chunk.chunks_exact_mut(2) {
                phase += 0.03;
                let value = (phase.sin() * 6_000.0) as i32 + (rng.next() % 2_000) as i32 - 1_000;
                pair.copy_from_slice(&(value as i16).to_le_bytes());
            }
            let take = (samples - written).min(chunk.len() / 2);
            std::io::Write::write_all(&mut file, &chunk[..take * 2]).unwrap();
            written += take;
        }
    }
    let status = Command::new(afconvert)
        .args(["-f", "m4af", "-d", "aac@48000", "-b", "64000", "-c", "1"])
        .arg(&wav)
        .arg(&m4a)
        .status()
        .ok()?;
    let _ = fs::remove_file(&wav);
    // On a Mac a failed encode is a broken fixture, not a missing tool: a
    // year with no audio would pass every recording row unmeasured.
    assert!(
        status.success(),
        "afconvert could not encode the fixture's lecture"
    );
    let bytes = fs::read(&m4a).ok();
    let _ = fs::remove_file(&m4a);
    bytes
}

fn switch_body() -> (Vec<Value>, String) {
    let mut rng = Rng(0x4000);
    let terms = course_terms(SWITCH_NOTE);
    let lines: Vec<_> = (0..SWITCH_WORDS / 80)
        .map(|_| sentence(&mut rng, &terms, 80))
        .collect();
    (
        lines.iter().map(|line| paragraph(line)).collect(),
        lines.join("\n"),
    )
}

#[test]
fn switch_note_has_exactly_four_thousand_words() {
    let (blocks, plain) = switch_body();
    assert_eq!(plain.split_whitespace().count(), 4_000);
    let text: Vec<_> = blocks
        .iter()
        .map(|block| block["content"][0]["text"].as_str().unwrap())
        .collect();
    assert_eq!(text.join("\n"), plain);
}

struct Fixture {
    courses: Vec<Course>,
    image_note: String,
    long_note: String,
    recordings: usize,
    links: usize,
}

fn seed(
    store: &Store,
    root: &Path,
    scratch: &Path,
    recordings: usize,
    note_count: usize,
) -> Fixture {
    let mut rng = Rng(0x5EED_1EAF);
    let courses: Vec<Course> = COURSE_NAMES
        .iter()
        .enumerate()
        .map(|(index, name)| Course {
            id: format!("year-course-{index}"),
            name: (*name).into(),
            color: "blue".into(),
            icon: "book".into(),
            professor: None,
            semester: Some("2026–2027".into()),
            credits: None,
            schedule: None,
            order: index as i64,
            archived: false,
            created_at: DATE.into(),
            updated_at: DATE.into(),
            meetings: vec![],
            lecture_recording: "ask".into(),
            lecture_notify: false,
        })
        .collect();
    for course in &courses {
        organization::upsert_course(store, course).unwrap();
        for week in 0..WEEKS {
            organization::upsert_section(
                store,
                &Section {
                    id: format!("{}-week-{week}", course.id),
                    course_id: course.id.clone(),
                    name: format!("Week {}", week + 1),
                    order: week as i64,
                },
            )
            .unwrap();
        }
    }
    let tags: Vec<Tag> = (0..TAGS)
        .map(|index| Tag {
            id: format!("year-tag-{index}"),
            namespace: (index % 4 == 0).then(|| "type".into()),
            name: format!("topic-{index}"),
            color: "gray".into(),
        })
        .collect();
    for tag in &tags {
        organization::upsert_tag(store, tag).unwrap();
    }

    // Notes, round-robin over courses and in order through the weeks, about
    // 600 words each; every one links to two earlier notes of its course.
    let terms: Vec<_> = (0..COURSES).map(course_terms).collect();
    let mut by_course: Vec<Vec<(String, String)>> = vec![Vec::new(); COURSES];
    let mut all = Vec::with_capacity(note_count);
    let mut links = 0;
    for index in 0..note_count {
        let course = index % COURSES;
        let position = index / COURSES;
        let week = position * WEEKS / note_count.div_ceil(COURSES);
        let id = format!("year-{index}");
        let title = format!("{} — lecture {}", COURSE_NAMES[course], position + 1);
        let words = if index == COURSES {
            LONG_NOTE_WORDS
        } else {
            300 + rng.below(600)
        };
        let (mut content, mut plain) = body(&mut rng, &terms[course], words);
        let earlier = &by_course[course];
        for _ in 0..LINKS_PER_NOTE.min(earlier.len()) {
            let (target_id, target_title) = &earlier[rng.below(earlier.len())];
            content.push(json!({"type":"paragraph","content":[
                {"type":"text","text":"See "},
                {"type":"wikiLink","attrs":{"noteId":target_id,"title":target_title}}
            ]}));
            plain.push_str(&format!("\nSee {target_title}"));
            links += 1;
        }
        let tag_ids = (0..rng.below(4))
            .map(|_| tags[rng.below(TAGS)].id.clone())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        by_course[course].push((id.clone(), title.clone()));
        all.push(Note {
            id,
            title,
            doc: json!({"type":"doc","content":content}),
            plain_text: plain,
            updated_at: DATE.into(),
            created_at: DATE.into(),
            course_id: Some(courses[course].id.clone()),
            section_id: Some(format!("{}-week-{week}", courses[course].id)),
            tag_ids,
            pinned: false,
            archived: false,
            trashed_at: None,
            order: position as i64,
            import_key: None,
            imported_at: None,
            lecture_key: None,
        });
    }
    let image_note = all[0].id.clone();
    let long_note = all[COURSES].id.clone();

    // Replace a first lecture (no outgoing links) with a fixed text without
    // shifting the seeded random sequence for the rest of the library.
    let (content, plain) = switch_body();
    all[SWITCH_NOTE].doc = json!({"type":"doc","content":content});
    all[SWITCH_NOTE].plain_text = plain;

    // Images: 20 photographs of a board in one note, the rest a figure or two
    // each across the year.
    let photos: Vec<_> = (0..IMAGE_NOTE_IMAGES)
        .map(|index| fixture_asset(store, root, &bmp(index as u32 + 1, 1024, 768), "image/bmp"))
        .collect();
    let image_doc = all[0].doc["content"].as_array_mut().unwrap();
    for asset in &photos {
        image_doc.insert(
            0,
            json!({"type":"image","attrs":{"assetId":asset.id,"alt":"Board"}}),
        );
    }
    for index in IMAGE_NOTE_IMAGES..IMAGES {
        let asset = fixture_asset(store, root, &bmp(index as u32 + 1, 320, 240), "image/bmp");
        let target = 1 + index % (note_count - 1);
        let note = &mut all[if target == SWITCH_NOTE { 2 } else { target }];
        note.doc["content"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"image","attrs":{"assetId":asset.id,"alt":"Figure"}}));
    }
    notes::upsert_many(store, &all).unwrap();

    // Slide decks: one 200-page deck (the reader's row), the rest 40 pages.
    for index in 0..PDFS {
        let (pages, side) = if index == 0 { (200, 256) } else { (40, 128) };
        let asset = fixture_asset(
            store,
            root,
            &deck_pdf(1_000 + index, pages, side),
            "application/pdf",
        );
        let note = &all[index * note_count / PDFS];
        assets::upsert_attachment(
            store,
            &attachment(
                format!("year-deck-{index}"),
                &note.id,
                &asset,
                format!("Slides {}.pdf", index + 1),
            ),
        )
        .unwrap();
    }

    // Recordings: one per lecture for the first notes of each course,
    // between 50 and 90 minutes -- the 90-minute one is the player's row.
    let mut written = 0;
    for index in 0..recordings {
        let minutes = if index == 0 {
            90
        } else {
            50 + (index * 7) % 41
        };
        let Some(bytes) = recording(scratch, index as u32 + 1, minutes) else {
            break;
        };
        let asset = fixture_asset(store, root, &bytes, "audio/mp4");
        let note = &all[index % note_count];
        assets::upsert_attachment(
            store,
            &attachment(
                format!("year-recording-{index}"),
                &note.id,
                &asset,
                format!("Lecture {}.m4a", index + 1),
            ),
        )
        .unwrap();
        written += 1;
    }

    for index in 0..TASKS {
        let course = &courses[index % COURSES];
        let done = index % 2 == 0;
        tasks::upsert(
            store,
            &Task {
                id: format!("year-task-{index}"),
                title: format!("Problem set {}", index + 1),
                details: String::new(),
                status: if done { "done" } else { "open" }.into(),
                priority: "normal".into(),
                course_id: Some(course.id.clone()),
                parent_id: None,
                tag_ids: vec![],
                due_at: Some(format!(
                    "2026-{:02}-{:02}T23:59:00.000Z",
                    9 + index % 4,
                    1 + index % 28
                )),
                remind_at: None,
                reminded_at: None,
                recurrence: None,
                completed_at: done.then(|| DATE.into()),
                last_completed_at: None,
                trashed_at: None,
                created_at: DATE.into(),
                updated_at: DATE.into(),
                order: index as i64,
                import_key: None,
            },
        )
        .unwrap();
    }

    Fixture {
        courses,
        image_note,
        long_note,
        recordings: written,
        links,
    }
}

fn time<T>(
    rows: &mut Vec<(String, Duration, String)>,
    name: &str,
    work: impl FnOnce() -> (T, String),
) -> T {
    let started = Instant::now();
    let (value, note) = work();
    rows.push((name.into(), started.elapsed(), note));
    value
}

fn directory_bytes(path: &Path) -> u64 {
    fs::read_dir(path)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| match entry.file_type() {
                    Ok(kind) if kind.is_dir() => directory_bytes(&entry.path()),
                    _ => entry.metadata().map(|meta| meta.len()).unwrap_or(0),
                })
                .sum()
        })
        .unwrap_or(0)
}

#[test]
#[ignore = "developer fixture; writes several GB (with recordings) to a throwaway location"]
fn year_library() {
    let note_count = match std::env::var("NB_YEAR_NOTES") {
        Err(std::env::VarError::NotPresent) => GRAPH_NOTES,
        Ok(value) if value == GRAPH_NOTES.to_string() => GRAPH_NOTES,
        Ok(value) if value == SEARCH_NOTES.to_string() => SEARCH_NOTES,
        _ => panic!("NB_YEAR_NOTES must be 1500 or 10000"),
    };
    let kept = std::env::var_os("NB_YEAR_LIBRARY").map(PathBuf::from);
    let semantic = std::env::var_os("NB_YEAR_SEMANTIC").is_some();
    assert!(
        !semantic || kept.is_none(),
        "semantic measurements require a temporary library"
    );
    let temp = tempfile::tempdir().unwrap();
    let root = kept.clone().unwrap_or_else(|| temp.path().join("library"));
    assert!(
        !root.join(DATABASE_FILE).exists(),
        "{} already holds a library; the fixture only writes to a new folder",
        root.display()
    );
    fs::create_dir_all(&root).unwrap();
    let asset_root = root.join(ASSETS_DIR);
    let recordings = std::env::var("NB_YEAR_RECORDINGS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_RECORDINGS);
    let store = Store::open(&root.join(DATABASE_FILE), Arc::new(AtomicBool::new(false))).unwrap();

    let mut rows = Vec::new();
    let fixture = time(&mut rows, "Write the fixture", || {
        let fixture = seed(&store, &asset_root, temp.path(), recordings, note_count);
        let note = format!(
            "{note_count} notes, {} links, {IMAGES} images, {PDFS} PDFs, {} recordings, {TASKS} tasks, {} MB",
            fixture.links,
            fixture.recordings,
            directory_bytes(&root) / 1_000_000
        );
        (fixture, note)
    });
    let course = fixture.courses[0].id.clone();

    time(&mut rows, "Note list: one course", || {
        let rows = notes::query(
            &store,
            &NoteQuery {
                course_id: Some(Some(course.clone())),
                ..Default::default()
            },
        )
        .unwrap();
        ((), format!("{} rows", rows.len()))
    });
    time(&mut rows, "Note list: whole library", || {
        let rows = notes::query(&store, &NoteQuery::default()).unwrap();
        ((), format!("{} rows", rows.len()))
    });
    time(&mut rows, "Search: one course term", || {
        let hits = notes::search(
            &store,
            &NoteQuery {
                text: Some("eigenvalue14".into()),
                ..Default::default()
            },
        )
        .unwrap();
        ((), format!("{} hits", hits.len()))
    });
    time(&mut rows, "PDF backfill (without idle delays)", || {
        use notabene_docparse_client::{run_pages, Helper, Limits, Request, Slot};
        let helper = Helper::new(env!("NOTABENE_DOCPARSE_BUILT"));
        let pending = super::pdf_index::pending(&store).unwrap();
        assert_eq!(pending.len(), PDFS);
        let mut total = 0;
        for (id, asset) in pending {
            let bytes = fs::read(asset_root.join(&asset[..2]).join(&asset)).unwrap();
            let request = Request::PdfPageText {
                length: bytes.len() as u64,
                pages: (1..=5000).collect(),
            };
            let pages = run_pages(
                &helper,
                &request,
                &bytes,
                &Limits::default(),
                &Slot::default(),
            )
            .unwrap();
            total += pages.len();
            super::pdf_index::publish(&store, &id, &asset, pages).unwrap();
        }
        assert_eq!(total, 200 + (PDFS - 1) * 40);
        ((), format!("{total} pages"))
    });
    if semantic {
        semantic_timings(&store, note_count);
        return;
    }
    time(&mut rows, "Search: PDF pages and count", || {
        let q = NoteQuery {
            text: Some("topic14".into()),
            pdf_pages: Some(true),
            sort: Some("relevance".into()),
            ..Default::default()
        };
        let hits = notes::query(&store, &q).unwrap();
        let count = notes::count(&store, &q).unwrap();
        assert_eq!(count, PDFS as i64);
        ((), format!("{} notes, {} returned", count, hits.len()))
    });
    time(&mut rows, "Graph read, with mentions", || {
        let graph = graph::read(&store, true).unwrap();
        (
            (),
            format!("{} nodes, {} edges", graph.nodes.len(), graph.edges.len()),
        )
    });
    time(&mut rows, "Harvest input: one course's text", || {
        let texts = vocabulary::list_note_texts(&store, Some(&course)).unwrap();
        let bytes: usize = texts.iter().map(|text| text.plain_text.len()).sum();
        (
            (),
            format!("{} notes, {} kB over IPC", texts.len(), bytes / 1_000),
        )
    });
    time(&mut rows, "Open the 20-image note (row)", || {
        let note = notes::get(&store, &fixture.image_note).unwrap().unwrap();
        (
            (),
            format!("{} blocks", note.doc["content"].as_array().unwrap().len()),
        )
    });
    time(&mut rows, "Open the 4,000-word note", || {
        let note = notes::get(&store, &format!("year-{SWITCH_NOTE}"))
            .unwrap()
            .unwrap();
        assert_eq!(note.plain_text.split_whitespace().count(), SWITCH_WORDS);
        ((), note.title)
    });
    let mut long = time(&mut rows, "Open the 30,000-word note", || {
        let note = notes::get(&store, &fixture.long_note).unwrap().unwrap();
        let note_bytes = note.doc.to_string().len();
        (note, format!("{} kB of document JSON", note_bytes / 1_000))
    });
    time(&mut rows, "Save the 30,000-word note", || {
        let previous = long.updated_at.clone();
        long.doc["content"][0] = paragraph("An edited opening paragraph");
        long.updated_at = "2026-09-01T09:00:00.000Z".into();
        assert!(notes::upsert_if_unchanged(&store, &long, &previous).unwrap());
        ((), "links and search row rebuilt".into())
    });

    time(&mut rows, "Export: one course to Word", || {
        let ids: Vec<String> = (0..note_count)
            .step_by(COURSES)
            .map(|index| format!("year-{index}"))
            .collect();
        let target = temp.path().join("course.docx");
        let options = serde_json::from_value(json!({"format":"docx","layout":"combined"})).unwrap();
        crate::note_export::export_for_agent(&store, &asset_root, &ids, options, &target).unwrap();
        let bytes = fs::metadata(&target).unwrap().len();
        ((), format!("{} notes, {} MB", ids.len(), bytes / 1_000_000))
    });
    let vault = temp.path().join("vault");
    for index in 0..500 {
        let folder = vault.join(format!("Course {}/Week {}", index % 8, index % 12));
        fs::create_dir_all(&folder).unwrap();
        let text = format!(
            "# Part one\n\nSee [[Lecture {}]] and ![[figure-{}.bmp]]. #exam\n\n- one\n- **two**\n\n{}",
            (index + 7) % 500,
            index % 100,
            "A paragraph about energy, cells and proof.\n\n".repeat(40)
        );
        fs::write(folder.join(format!("Lecture {index}.md")), text).unwrap();
        if index < 100 {
            let picture = bmp(index as u32 + 9_000, 320, 240);
            fs::write(folder.join(format!("figure-{index}.bmp")), picture).unwrap();
        }
    }
    time(&mut rows, "Import: read a 500-note Obsidian vault", || {
        let read = crate::folder_import::read_notes(
            &fs::canonicalize(&vault).unwrap(),
            notabene_core::sources::note::Flavour::Obsidian,
            &AtomicBool::new(false),
            &|_, _| {},
        )
        .unwrap();
        let bytes = serde_json::to_vec(&read).unwrap().len();
        ((), format!("{} kB over IPC", bytes / 1_000))
    });

    let library = transfer::export_library(&store).unwrap();
    let archive = temp.path().join("year.notabene-backup");
    time(&mut rows, "Backup: write and verify", || {
        crate::backup::write_archive(
            &library,
            &asset_root,
            &archive,
            &crate::backup::Job::silent(),
        )
        .unwrap();
        (
            (),
            format!(
                "{} MB archive",
                fs::metadata(&archive).unwrap().len() / 1_000_000
            ),
        )
    });
    let restored = temp.path().join("restored");
    time(&mut rows, "Restore: assets", || {
        crate::backup::restore_all_assets(&archive, &restored).unwrap();
        ((), format!("{} MB", directory_bytes(&restored) / 1_000_000))
    });
    let _ = fs::remove_file(&archive);
    let _ = fs::remove_dir_all(&restored);

    eprintln!("\n| Row (Rust side) | Time | |\n|---|---:|---|");
    for (name, elapsed, note) in &rows {
        eprintln!(
            "| {name} | {:.1} ms | {note} |",
            elapsed.as_secs_f64() * 1_000.0
        );
    }
    if let Some(path) = kept {
        eprintln!("\nKept the library at {}. Point NotaBene at this folder (Settings → Data & storage) to measure the webview rows.", path.display());
    }
}

/// NB_YEAR_SEMANTIC=1 NB_YEAR_RECORDINGS=0 cargo test --lib year_library -- --ignored --nocapture
/// Start after PDF extraction. Include helper startup, extraction of excerpts
/// and SQLite publication. Measure completed index updates separately from saves.
fn semantic_timings(store: &Store, notes_count: usize) {
    let start = Instant::now();
    let mut index = crate::semantic::benchmark_index(store);
    let (total, indexed) = index();
    eprintln!(
        "semantic index: {indexed}/{total} passages in {:?}",
        start.elapsed()
    );
    // A long page is read in several passages.
    assert!(total >= notes_count + 200 + (PDFS - 1) * 40);
    assert!(indexed > 0);
    let mut note = notes::get(store, &format!("year-{SWITCH_NOTE}"))
        .unwrap()
        .unwrap();
    let mut updates = Vec::new();
    let mut queries = Vec::new();
    let mut saves = Vec::new();
    for i in 0..20 {
        let previous = note.updated_at.clone();
        note.title = format!("Linear algebra lecture {i}");
        note.updated_at = format!("2026-09-01T10:00:{i:02}.000Z");
        let start = Instant::now();
        assert!(notes::upsert_if_unchanged(store, &note, &previous).unwrap());
        saves.push(start.elapsed());
        let start = Instant::now();
        let (read, understood) = index();
        assert!(read > 0 && read == understood);
        updates.push(start.elapsed());
        let start = Instant::now();
        let mut embedded = false;
        notes::query_hybrid(
            store,
            // Never the same twice: the last questions are remembered.
            &format!("how do eigenvectors change under a linear transformation {i}"),
            10,
            |query| {
                let result = crate::semantic::query_vector(query);
                embedded = result.is_some();
                result
            },
        )
        .unwrap();
        assert!(embedded);
        queries.push(start.elapsed());
    }
    for (name, mut times) in [
        ("save", saves),
        ("index update", updates),
        ("hybrid query", queries),
    ] {
        times.sort();
        eprintln!(
            "{name}: median {:?}, p95 {:?}, max {:?}",
            (times[9] + times[10]) / 2,
            times[18],
            times[19]
        );
    }
}
