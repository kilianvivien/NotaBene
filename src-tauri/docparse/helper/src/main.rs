//! `notabene-docparse`: NotaBene's document parser, out of the app's process.
//!
//! AnyDoc and pdf-inspector read untrusted binaries. A panic in them could be
//! caught; a stack overflow or an abort could not, and it ended NotaBene. In
//! here the worst a document can do is end this process, which the app's
//! supervisor (`notabene_docparse_client::supervisor`) reports as a named
//! error.
//!
//! One request per process, over stdio (`protocol` in the client crate): a
//! header line, the document's bytes, then one JSON answer line on stdout.
//! This program never opens a path and never touches the network; the
//! filename in the header only names the note and picks a format.

mod convert;
mod render;

use std::io::{BufRead, Read, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use notabene_docparse_client::protocol::{Request, Response, HELPER_DEADLINE, MAX_HEADER_BYTES};

fn main() -> ExitCode {
    // If the app is gone without having killed us, stop anyway: nothing will
    // ever read the answer.
    std::thread::spawn(|| {
        std::thread::sleep(HELPER_DEADLINE);
        eprintln!("notabene-docparse: deadline reached");
        std::process::abort();
    });

    let (request, body) = match read_request(&mut std::io::stdin().lock()) {
        Ok(read) => read,
        Err(error) => {
            // A protocol fault is the app's bug, not the document's: exit
            // non-zero so the supervisor reports it rather than parsing on.
            eprintln!("notabene-docparse: {error}");
            return ExitCode::from(2);
        }
    };

    let response = match convert_caught(request, body) {
        Ok(response) => response,
        Err(error) => Response::Err(error),
    };

    let mut stdout = std::io::stdout().lock();
    let written = serde_json::to_writer(&mut stdout, &response)
        .map_err(std::io::Error::other)
        .and_then(|()| stdout.write_all(b"\n"))
        .and_then(|()| stdout.flush());
    match written {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("notabene-docparse: could not answer: {error}");
            ExitCode::from(3)
        }
    }
}

/// A panic inside a parser is still a document the parser could not read,
/// and the app said so before the move (`conversion_failed:` from the
/// `spawn_blocking` join). Keep that answer; only what cannot be caught -- an
/// abort, a stack overflow -- becomes a crash.
fn convert_caught(request: Request, body: Vec<u8>) -> Result<Response, String> {
    std::panic::catch_unwind(move || match request {
        Request::Convert { filename, .. } => {
            convert::convert(body, PathBuf::from(filename)).map(Response::Ok)
        }
        Request::ConvertPdfWithOcr {
            filename, pages, ..
        } => convert::convert_pdf_with_ocr(body, PathBuf::from(filename), pages).map(Response::Ok),
        Request::PdfPageText { pages, .. } => {
            convert::pdf_page_texts(&body, &pages).map(Response::Pages)
        }
    })
    .unwrap_or_else(|payload| {
        let message = payload
            .downcast_ref::<&str>()
            .map(|text| text.to_string())
            .or_else(|| payload.downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "the document reader panicked".into());
        Err(format!("conversion_failed:{message}"))
    })
}

/// The header line, then exactly the bytes it announced. Bounded at both
/// steps, and checked again here: the helper cannot know its stdin is the app.
fn read_request(input: &mut impl BufRead) -> Result<(Request, Vec<u8>), String> {
    let mut header = Vec::new();
    input
        .take(MAX_HEADER_BYTES as u64 + 1)
        .read_until(b'\n', &mut header)
        .map_err(|error| format!("reading the header: {error}"))?;
    if header.last() != Some(&b'\n') {
        return Err("the header is missing or too long".into());
    }
    let request: Request =
        serde_json::from_slice(&header).map_err(|error| format!("bad header: {error}"))?;
    request.check()?;

    let length = request.length();
    let mut body = Vec::with_capacity(length as usize);
    input
        .take(length)
        .read_to_end(&mut body)
        .map_err(|error| format!("reading the document: {error}"))?;
    if body.len() as u64 != length {
        return Err(format!(
            "the document ended after {} of {length} bytes",
            body.len()
        ));
    }
    Ok((request, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn framed(header: &str, body: &[u8]) -> Vec<u8> {
        let mut input = header.as_bytes().to_vec();
        input.push(b'\n');
        input.extend_from_slice(body);
        input
    }

    #[test]
    fn reads_exactly_the_announced_bytes() {
        let input = framed(
            r#"{"op":"convert","filename":"a.md","length":3}"#,
            b"abcdef",
        );
        let (request, body) = read_request(&mut input.as_slice()).unwrap();
        assert_eq!(request.filename(), "a.md");
        assert_eq!(body, b"abc");
    }

    #[test]
    fn refuses_a_short_document_rather_than_converting_half_of_it() {
        let input = framed(r#"{"op":"convert","filename":"a.md","length":10}"#, b"abc");
        assert!(read_request(&mut input.as_slice())
            .unwrap_err()
            .contains("3 of 10"));
    }

    #[test]
    fn refuses_a_header_without_an_end() {
        assert!(read_request(&mut &b"{\"op\":"[..]).is_err());
    }

    #[test]
    fn refuses_an_announced_length_over_the_bound() {
        let header = format!(
            r#"{{"op":"convert","filename":"a.pdf","length":{}}}"#,
            notabene_docparse_client::protocol::MAX_INPUT_BYTES + 1
        );
        let error = read_request(&mut framed(&header, b"").as_slice()).unwrap_err();
        assert!(error.starts_with("too_large:"), "{error}");
    }

    #[test]
    fn refuses_fields_the_protocol_does_not_have() {
        let input = framed(
            r#"{"op":"convert","filename":"a.md","length":0,"path":"/etc"}"#,
            b"",
        );
        assert!(read_request(&mut input.as_slice()).is_err());
    }
}
