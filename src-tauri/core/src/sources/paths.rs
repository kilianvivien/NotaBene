//! Paths inside a source, always `/`-separated and relative to its root.

const IMAGE_MIME: [(&str, &str); 8] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("svg", "image/svg+xml"),
    ("bmp", "image/bmp"),
    ("avif", "image/avif"),
];

pub fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

pub fn dirname(path: &str) -> &str {
    path.rfind('/').map_or("", |index| &path[..index])
}

/// The lower-case extension of the last segment; none for a dotfile.
pub fn extension_of(path: &str) -> String {
    let name = basename(path);
    match name.rfind('.') {
        Some(dot) if dot > 0 => name[dot + 1..].to_lowercase(),
        _ => String::new(),
    }
}

pub fn is_image_path(path: &str) -> bool {
    let extension = extension_of(path);
    IMAGE_MIME.iter().any(|(known, _)| *known == extension)
}

pub fn is_markdown_path(path: &str) -> bool {
    matches!(extension_of(path).as_str(), "md" | "markdown")
}

/// The image's type from its name. An image stored as
/// `application/octet-stream` does not render.
pub fn image_mime(path: &str) -> &'static str {
    let extension = extension_of(path);
    IMAGE_MIME
        .iter()
        .find(|(known, _)| *known == extension)
        .map_or("application/octet-stream", |(_, mime)| mime)
}

/// `name.replace(/\.(?:md|markdown)$/i, '')`.
pub fn strip_extension(name: &str) -> &str {
    for suffix in [".markdown", ".md"] {
        if name.len() >= suffix.len() {
            let cut = name.len() - suffix.len();
            if name.is_char_boundary(cut) && name[cut..].eq_ignore_ascii_case(suffix) {
                return &name[..cut];
            }
        }
    }
    name
}

/// Join `relative` onto `directory`, resolving `.` and `..`. `None` for a
/// path that climbs out of the source — it cannot name anything we were
/// given.
pub fn join_path(directory: &str, relative: &str) -> Option<String> {
    let mut parts: Vec<&str> = if directory.is_empty() {
        Vec::new()
    } else {
        directory.split('/').collect()
    };
    for part in relative.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// Path depth: `a/b.md` is 2.
pub fn depth(path: &str) -> usize {
    path.split('/').count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_and_refuses_climbing_out() {
        assert_eq!(join_path("a/b", "../c.png").as_deref(), Some("a/c.png"));
        assert_eq!(join_path("", "./x/./y").as_deref(), Some("x/y"));
        assert_eq!(join_path("a", "../../x"), None);
    }

    #[test]
    fn names_and_extensions() {
        assert_eq!(strip_extension("Week 4.MD"), "Week 4");
        assert_eq!(extension_of(".obsidian"), "");
        assert_eq!(image_mime("a/b.JPG"), "image/jpeg");
    }
}
