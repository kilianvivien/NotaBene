//! The helper and its supervisor together, as real processes.
//!
//! The conversions run the real `notabene-docparse`. The failures a document
//! could cause -- an abort, a stack overflow, a hang, a flood of output --
//! are played by this test binary re-run as a child with one ignored test
//! selected (`stand_in`), because the real parsers cannot be made to fail on
//! cue. Each such test then converts a document again: the parent being alive
//! and still working is the point.

use std::ffi::OsString;
use std::time::{Duration, Instant};

use notabene_docparse_client::protocol::Request;
use notabene_docparse_client::supervisor::{self, Helper, Limits, Slot};

fn real_helper() -> Helper {
    Helper::new(env!("CARGO_BIN_EXE_notabene-docparse"))
}

/// This test binary, running only the ignored test that plays `fault`.
fn stand_in(fault: &str) -> Helper {
    Helper {
        program: std::env::current_exe().expect("test binary"),
        args: [
            &format!("stand_in_{fault}"),
            "--exact",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ]
        .into_iter()
        .map(OsString::from)
        .collect(),
    }
}

fn convert(
    helper: &Helper,
    filename: &str,
    body: &[u8],
    limits: &Limits,
) -> Result<String, String> {
    let request = Request::Convert {
        filename: filename.into(),
        length: body.len() as u64,
    };
    supervisor::run(helper, &request, body, limits, &Slot::default())
        .map(|document| document.markdown)
}

fn code(error: &str) -> &str {
    error.split(':').next().unwrap_or_default()
}

/// The parent is still here and can still convert.
fn still_converts() {
    let markdown = convert(
        &real_helper(),
        "after.md",
        b"# Still here",
        &Limits::default(),
    )
    .unwrap();
    assert_eq!(markdown, "# Still here");
}

#[test]
fn converts_markdown_through_the_helper() {
    let request = Request::Convert {
        filename: "week-four.md".into(),
        length: 18,
    };
    let document = supervisor::run(
        &real_helper(),
        &request,
        b"# Week four\n\nNotes",
        &Limits::default(),
        &Slot::default(),
    )
    .unwrap();
    assert_eq!(document.source.format, "markdown");
    assert_eq!(document.metadata.title, "week-four");
    assert_eq!(document.diagnostics.parser, "plain-text");
}

#[test]
fn converts_a_csv_with_anydoc_in_the_helper() {
    let markdown = convert(
        &real_helper(),
        "dates.csv",
        b"year,event\n1789,revolution",
        &Limits::default(),
    )
    .unwrap();
    assert!(markdown.contains("1789"), "{markdown}");
}

#[test]
fn converts_a_pdf_with_recognised_pages_in_the_helper() {
    // Not a real PDF: the page-by-page reader refuses it with the same
    // `malformed:` it did in process, which proves the OCR request reached it.
    let body = b"%PDF-1.7\nnot really";
    let request = Request::ConvertPdfWithOcr {
        filename: "scan.pdf".into(),
        length: body.len() as u64,
        pages: vec![notabene_docparse_client::OcrPageText {
            page: 1,
            text: "Read".into(),
        }],
    };
    let error = supervisor::run(
        &real_helper(),
        &request,
        body,
        &Limits::default(),
        &Slot::default(),
    )
    .unwrap_err();
    assert_eq!(code(&error), "malformed", "{error}");
}

#[test]
fn a_malformed_document_is_the_parser_s_own_error_not_a_crash() {
    for (name, body) in [
        (
            "torn.docx",
            &b"PK\x03\x04 this is not a zip archive at all"[..],
        ),
        ("torn.pdf", &b"%PDF-1.7\n1 0 obj << /Type /Catalog"[..]),
        ("noise.xlsx", &[0xffu8; 64][..]),
    ] {
        let error = convert(&real_helper(), name, body, &Limits::default()).unwrap_err();
        assert!(
            !matches!(
                code(&error),
                "parser_crashed" | "parser_timeout" | "parser_unavailable"
            ),
            "{name}: {error}"
        );
    }
}

#[test]
fn a_text_file_that_is_not_utf8_keeps_its_old_message() {
    let error = convert(
        &real_helper(),
        "notes.txt",
        &[0xff, 0xfe, 0x00],
        &Limits::default(),
    )
    .unwrap_err();
    assert_eq!(
        error,
        "conversion_failed:the selected text file is not UTF-8"
    );
}

#[test]
fn an_abort_in_the_helper_is_a_named_crash_and_the_parent_lives() {
    let error = convert(&stand_in("abort"), "x.docx", b"doc", &Limits::default()).unwrap_err();
    assert_eq!(code(&error), "parser_crashed", "{error}");
    still_converts();
}

#[test]
fn a_stack_overflow_in_the_helper_is_a_named_crash_and_the_parent_lives() {
    let error = convert(
        &stand_in("stack_overflow"),
        "x.docx",
        b"doc",
        &Limits::default(),
    )
    .unwrap_err();
    assert_eq!(code(&error), "parser_crashed", "{error}");
    still_converts();
}

#[test]
fn a_hanging_helper_is_killed_at_the_deadline() {
    let limits = Limits {
        timeout: Duration::from_millis(400),
        ..Limits::default()
    };
    let started = Instant::now();
    let error = convert(&stand_in("hang"), "x.docx", b"doc", &limits).unwrap_err();
    assert_eq!(code(&error), "parser_timeout", "{error}");
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "{:?}",
        started.elapsed()
    );
    still_converts();
}

#[test]
fn an_answer_over_the_output_bound_is_refused_and_the_helper_killed() {
    let limits = Limits {
        max_output: 64 * 1024,
        ..Limits::default()
    };
    let started = Instant::now();
    let error = convert(&stand_in("flood"), "x.docx", b"doc", &limits).unwrap_err();
    assert_eq!(code(&error), "too_large", "{error}");
    // The flood never ends on its own; only the kill stops it.
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "{:?}",
        started.elapsed()
    );
    still_converts();
}

#[test]
fn a_flood_of_stderr_never_blocks_the_answer() {
    let error = convert(
        &stand_in("stderr_flood"),
        "x.docx",
        b"doc",
        &Limits::default(),
    )
    .unwrap_err();
    // The stand-in floods stderr then exits 1: what matters is that we got here.
    assert_eq!(code(&error), "parser_crashed", "{error}");
}

#[test]
fn cancelling_kills_a_running_conversion() {
    let slot = Slot::default();
    let runner = {
        let slot = slot.clone();
        std::thread::spawn(move || {
            let request = Request::Convert {
                filename: "x.docx".into(),
                length: 3,
            };
            supervisor::run(
                &stand_in("hang"),
                &request,
                b"doc",
                &Limits::default(),
                &slot,
            )
        })
    };
    let started = Instant::now();
    while !slot.is_running() {
        assert!(started.elapsed() < Duration::from_secs(10), "never started");
        std::thread::sleep(Duration::from_millis(5));
    }
    slot.cancel();
    let error = runner.join().unwrap().unwrap_err();
    assert_eq!(code(&error), "cancelled", "{error}");
    assert!(started.elapsed() < Duration::from_secs(10));
    still_converts();
}

#[test]
fn a_cancel_that_arrives_first_starts_nothing() {
    let slot = Slot::default();
    slot.cancel();
    let request = Request::Convert {
        filename: "a.md".into(),
        length: 1,
    };
    let error =
        supervisor::run(&real_helper(), &request, b"a", &Limits::default(), &slot).unwrap_err();
    assert_eq!(code(&error), "cancelled");
}

#[test]
fn a_missing_helper_is_named_never_replaced_by_parsing_in_process() {
    let error = convert(
        &Helper::new("/nonexistent/notabene-docparse"),
        "a.md",
        b"a",
        &Limits::default(),
    )
    .unwrap_err();
    assert_eq!(code(&error), "parser_unavailable", "{error}");
}

#[test]
fn a_document_over_the_input_bound_never_reaches_a_process() {
    let request = Request::Convert {
        filename: "big.pdf".into(),
        length: notabene_docparse_client::protocol::MAX_INPUT_BYTES + 1,
    };
    // A body that disagrees with the header would be refused too, but the
    // bound is checked first; no allocation of 256 MB needed.
    let error = supervisor::run(
        &real_helper(),
        &request,
        b"",
        &Limits::default(),
        &Slot::default(),
    )
    .unwrap_err();
    assert_eq!(code(&error), "too_large");
}

#[cfg(unix)]
#[test]
fn the_helper_inherits_none_of_the_app_s_environment() {
    std::env::set_var("NOTABENE_PROBE_SECRET", "sk-should-not-leak");
    let helper = Helper {
        program: "/bin/sh".into(),
        args: ["-c", r#"cat >/dev/null; if [ -z "$NOTABENE_PROBE_SECRET$HOME" ]; then echo '{"err":"probe:clean"}'; else echo '{"err":"probe:leaked"}'; fi"#]
            .into_iter()
            .map(OsString::from)
            .collect(),
    };
    let error = convert(&helper, "a.md", b"a", &Limits::default()).unwrap_err();
    assert_eq!(error, "probe:clean");
}

// ---------------------------------------------------------------------------
// Stand-ins. Ignored, so a normal run never executes them; `stand_in()` runs
// one at a time in a child process with `--ignored --exact`.

#[test]
#[ignore = "stand-in helper, run as a child process"]
fn stand_in_abort() {
    std::process::abort();
}

#[test]
#[ignore = "stand-in helper, run as a child process"]
fn stand_in_stack_overflow() {
    #[allow(unconditional_recursion)]
    fn deeper(depth: u64) -> u64 {
        let frame = [depth; 64];
        std::hint::black_box(&frame);
        deeper(depth + 1) + std::hint::black_box(frame[0])
    }
    std::hint::black_box(deeper(0));
}

#[test]
#[ignore = "stand-in helper, run as a child process"]
fn stand_in_hang() {
    std::thread::sleep(Duration::from_secs(3600));
}

#[test]
#[ignore = "stand-in helper, run as a child process"]
fn stand_in_flood() {
    use std::io::Write;
    let line = [b'x'; 8192];
    let mut stdout = std::io::stdout().lock();
    loop {
        if stdout.write_all(&line).is_err() {
            return;
        }
    }
}

#[test]
#[ignore = "stand-in helper, run as a child process"]
fn stand_in_stderr_flood() {
    use std::io::Write;
    let line = [b'e'; 8192];
    let mut stderr = std::io::stderr().lock();
    for _ in 0..2048 {
        let _ = stderr.write_all(&line);
    }
    std::process::exit(1);
}
