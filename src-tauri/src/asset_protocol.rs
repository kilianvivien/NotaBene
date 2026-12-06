//! `nbasset:`, the asset store served to the webview by content id (plan §6
//! item 1).
//!
//! Before 1.7 every image, PDF and recording crossed IPC as one base64 string
//! and was rebuilt as a `Blob` in the webview: a 90-minute lecture was a ~57 MB
//! string before the first second played. The webview now asks for
//! `nbasset://localhost/{id}` and WebKit reads it from disk, in ranges.
//!
//! The scheme is a security boundary, not only a transport (security row 18).
//! The webview's file scope was removed in 2026-09, and this must not hand it
//! back. So it serves exactly what `assets_get` would have: GET only, a
//! 64-character lowercase hex id that is a row in `assets`, read from the
//! content-addressed directory and nowhere else. No paths, no listing, no
//! query strings, and the stored MIME type under `nosniff` with a CSP that
//! runs nothing, so an SVG opened as a document cannot script the app.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder};

use crate::db::{assets, location::LibraryAccess, Store};

pub const SCHEME: &str = "nbasset";

/// The most one response carries when the request leaves the end open
/// (`bytes=0-`, which is how WebKit starts every media load). The player asks
/// again for the next range, so a lecture is never held whole in a response.
const MAX_OPEN_RANGE: u64 = 4 * 1024 * 1024;

type Reply = Response<Vec<u8>>;

fn status(code: StatusCode) -> Reply {
    Response::builder()
        .status(code)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .expect("static response")
}

fn valid_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// `Content-Type` is the stored type, but only if it is a plain
/// `type/subtype` token: a header value is not the place for whatever a
/// backup happened to carry in that column.
fn safe_mime(mime: &str) -> &str {
    let token = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"!#$&-^_.+".contains(&byte))
    };
    match mime.split_once('/') {
        Some((kind, subtype)) if token(kind) && token(subtype) => mime,
        _ => "application/octet-stream",
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Range {
    Whole,
    /// Inclusive, as HTTP has it.
    Part(u64, u64),
    Unsatisfiable,
}

/// One `bytes=` range. A list of ranges is answered with the whole first
/// one's start onwards rather than a multipart body: nothing the webview
/// loads asks for more than one, and a parser that never builds multipart
/// cannot get one wrong.
fn parse_range(value: Option<&str>, size: u64) -> Range {
    let Some(value) = value else {
        return Range::Whole;
    };
    let Some(spec) = value.trim().strip_prefix("bytes=") else {
        return Range::Whole;
    };
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((start, end)) = first.split_once('-') else {
        return Range::Unsatisfiable;
    };
    if size == 0 {
        return Range::Unsatisfiable;
    }
    let last = size - 1;
    match (start.trim(), end.trim()) {
        ("", "") => Range::Unsatisfiable,
        ("", suffix) => match suffix.parse::<u64>() {
            Ok(0) | Err(_) => Range::Unsatisfiable,
            Ok(length) => Range::Part(size.saturating_sub(length), last),
        },
        (start, "") => match start.parse::<u64>() {
            Ok(start) if start <= last => Range::Part(start, last.min(start + MAX_OPEN_RANGE - 1)),
            _ => Range::Unsatisfiable,
        },
        (start, end) => match (start.parse::<u64>(), end.parse::<u64>()) {
            (Ok(start), Ok(end)) if start <= end && start <= last => {
                Range::Part(start, end.min(last))
            }
            _ => Range::Unsatisfiable,
        },
    }
}

/// The whole answer, without Tauri, so the rules are testable as rules.
fn respond(
    store: &Store,
    root: &Path,
    method: &Method,
    path: &str,
    query: Option<&str>,
    range: Option<&str>,
) -> Reply {
    if method != Method::GET {
        return status(StatusCode::METHOD_NOT_ALLOWED);
    }
    let id = path.strip_prefix('/').unwrap_or(path);
    if query.is_some() || !valid_id(id) {
        return status(StatusCode::NOT_FOUND);
    }
    let asset = match assets::stat(store, id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return status(StatusCode::NOT_FOUND),
        Err(_) => return status(StatusCode::INTERNAL_SERVER_ERROR),
    };
    let Ok(mut file) = File::open(root.join(&id[..2]).join(id)) else {
        return status(StatusCode::NOT_FOUND);
    };
    let size = match file.metadata() {
        Ok(metadata) if metadata.is_file() => metadata.len(),
        _ => return status(StatusCode::NOT_FOUND),
    };

    let builder = Response::builder()
        .header(header::CONTENT_TYPE, safe_mime(&asset.mime))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        )
        // Content-addressed: the bytes behind an id never change.
        .header(
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        );

    let (code, start, end) = match parse_range(range, size) {
        Range::Whole if size == 0 => {
            return builder
                .status(StatusCode::OK)
                .body(Vec::new())
                .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
        }
        Range::Whole => (StatusCode::OK, 0, size - 1),
        Range::Part(start, end) => (StatusCode::PARTIAL_CONTENT, start, end),
        Range::Unsatisfiable => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(Vec::new())
                .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
        }
    };
    let length = end - start + 1;
    let Ok(capacity) = usize::try_from(length) else {
        return status(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let mut body = vec![0; capacity];
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut body).is_err() {
        return status(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let builder = builder
        .status(code)
        .header(header::CONTENT_LENGTH, length.to_string());
    let builder = if code == StatusCode::PARTIAL_CONTENT {
        builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"))
    } else {
        builder
    };
    builder
        .body(body)
        .unwrap_or_else(|_| status(StatusCode::INTERNAL_SERVER_ERROR))
}

/// Registered on the builder. The read runs on a blocking thread: a 4 MiB
/// slice of a recording must not hold the main thread, which is where
/// WebKit asks.
pub fn handle<R: tauri::Runtime>(
    context: UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle();
    let (Some(store), Some(access)) = (app.try_state::<Store>(), app.try_state::<LibraryAccess>())
    else {
        responder.respond(status(StatusCode::SERVICE_UNAVAILABLE));
        return;
    };
    let store = store.inner().clone();
    let root = access.assets_path();
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let query = request.uri().query().map(str::to_owned);
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || {
        responder.respond(respond(
            &store,
            &root,
            &method,
            &path,
            query.as_deref(),
            range.as_deref(),
        ));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::model::Asset;
    use sha2::{Digest, Sha256};
    use std::sync::{atomic::AtomicBool, Arc};

    fn fixture(content: &[u8], mime: &str) -> (tempfile::TempDir, Store, String) {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(
            &temp.path().join("library.sqlite"),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let id = format!("{:x}", Sha256::digest(content));
        assets::upsert_asset(
            &store,
            &Asset {
                id: id.clone(),
                mime: mime.into(),
                bytes: content.len() as i64,
                width: None,
                height: None,
                created_at: "2026-12-06T00:00:00Z".into(),
            },
        )
        .unwrap();
        let path = temp.path().join("assets").join(&id[..2]).join(&id);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
        (temp, store, id)
    }

    fn get(store: &Store, root: &Path, path: &str, range: Option<&str>) -> Reply {
        respond(store, root, &Method::GET, path, None, range)
    }

    #[test]
    fn serves_a_stored_asset_whole_and_in_ranges() {
        let content = b"0123456789abcdef";
        let (temp, store, id) = fixture(content, "audio/mp4");
        let root = temp.path().join("assets");

        let whole = get(&store, &root, &format!("/{id}"), None);
        assert_eq!(whole.status(), StatusCode::OK);
        assert_eq!(whole.body(), content);
        assert_eq!(whole.headers()[header::CONTENT_TYPE], "audio/mp4");
        assert_eq!(whole.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");

        let part = get(&store, &root, &format!("/{id}"), Some("bytes=2-5"));
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.body(), b"2345");
        assert_eq!(part.headers()[header::CONTENT_RANGE], "bytes 2-5/16");

        let open = get(&store, &root, &format!("/{id}"), Some("bytes=10-"));
        assert_eq!(open.body(), b"abcdef");
        let suffix = get(&store, &root, &format!("/{id}"), Some("bytes=-3"));
        assert_eq!(suffix.body(), b"def");
        let past = get(&store, &root, &format!("/{id}"), Some("bytes=12-99"));
        assert_eq!(past.body(), b"cdef");

        let beyond = get(&store, &root, &format!("/{id}"), Some("bytes=16-"));
        assert_eq!(beyond.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(beyond.headers()[header::CONTENT_RANGE], "bytes */16");
    }

    #[test]
    fn an_open_range_is_answered_in_bounded_slices() {
        assert_eq!(
            parse_range(Some("bytes=0-"), 100 * 1024 * 1024),
            Range::Part(0, MAX_OPEN_RANGE - 1)
        );
        assert_eq!(parse_range(Some("bytes=5-1"), 10), Range::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=-0"), 10), Range::Unsatisfiable);
        assert_eq!(parse_range(Some("items=0-1"), 10), Range::Whole);
    }

    #[test]
    fn refuses_anything_but_a_get_of_a_known_id() {
        let (temp, store, id) = fixture(b"<svg/>", "image/svg+xml");
        let root = temp.path().join("assets");
        let path = format!("/{id}");

        let post = respond(&store, &root, &Method::POST, &path, None, None);
        assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(
            respond(&store, &root, &Method::GET, &path, Some("x=1"), None).status(),
            StatusCode::NOT_FOUND
        );
        for path in [
            "/",
            "/../library.sqlite",
            &format!("/{}/{id}", &id[..2]),
            &format!("/{}", id.to_uppercase()),
            &format!("/{}", &id[..63]),
            &format!("/{}", "0".repeat(64)),
        ] {
            assert_eq!(
                get(&store, &root, path, None).status(),
                StatusCode::NOT_FOUND,
                "{path}"
            );
        }

        // A file in the store with no row is not served either: the row is
        // what says the library holds it.
        let stray = "f".repeat(64);
        let stray_path = root.join("ff").join(&stray);
        std::fs::create_dir_all(stray_path.parent().unwrap()).unwrap();
        std::fs::write(stray_path, b"stray").unwrap();
        assert_eq!(
            get(&store, &root, &format!("/{stray}"), None).status(),
            StatusCode::NOT_FOUND
        );

        let svg = get(&store, &root, &path, None);
        assert!(svg.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("sandbox"));
    }

    #[test]
    fn a_stored_mime_is_a_header_only_when_it_is_a_token() {
        assert_eq!(safe_mime("image/png"), "image/png");
        assert_eq!(safe_mime("image/svg+xml"), "image/svg+xml");
        assert_eq!(
            safe_mime("text/html\r\nSet-Cookie: x"),
            "application/octet-stream"
        );
        assert_eq!(safe_mime("nonsense"), "application/octet-stream");
    }
}
