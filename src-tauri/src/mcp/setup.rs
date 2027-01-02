//! Adding NotaBene to Claude Code and the Claude app, and taking it out again.
//!
//! Every other agent is reached from inside NotaBene (`crate::agents`). Only
//! NotaBene's own entry is added, replaced or removed: the rest of the file is
//! read for nothing but keeping it.
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::stdio::{FLAG, TOKEN};

const NAME: &str = "notabene";

/// Which of the two has NotaBene in its settings.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct ClaudeApps {
    pub code: bool,
    pub desktop: bool,
}

fn code_entry(port: u16, token: &str) -> Value {
    json!({
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp"),
        "headers": { "Authorization": format!("Bearer {token}") }
    })
}

/// The Claude app skips a server that has an address, and wants a program to
/// start: NotaBene itself, which then only passes messages on (`stdio.rs`).
/// Seen in version 20.12914.
fn desktop_entry(program: &Path, port: u16, token: &str) -> Value {
    json!({
        "command": program,
        "args": [FLAG, port.to_string()],
        "env": { TOKEN: token }
    })
}

/// `refresh` only corrects entries that are there: one that the student took
/// out by hand does not come back at the next launch.
pub fn connect(
    home: &Path,
    program: &Path,
    port: u16,
    token: &str,
    refresh: bool,
) -> Result<ClaudeApps, &'static str> {
    let (code, desktop) = files(home);
    let has_code = code.exists() || home.join(".claude").is_dir();
    let has_desktop = desktop.parent().is_some_and(Path::is_dir);
    if !refresh && !has_code && !has_desktop {
        return Err("CLAUDE_NOT_FOUND");
    }
    Ok(ClaudeApps {
        code: has_code && put(&code, code_entry(port, token), refresh)?,
        desktop: has_desktop && put(&desktop, desktop_entry(program, port, token), refresh)?,
    })
}

/// Tries both before it reports a failure.
pub fn disconnect(home: &Path) -> Result<(), &'static str> {
    let (code, desktop) = files(home);
    take_out(&code).and(take_out(&desktop))
}

fn files(home: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
    (
        home.join(".claude.json"),
        home.join("Library/Application Support/Claude/claude_desktop_config.json"),
    )
}

fn read(path: &Path) -> Result<Map<String, Value>, &'static str> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Map::new()),
        Err(_) => return Err("CLAUDE_CONFIG_UNREADABLE"),
    };
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    serde_json::from_str(&text).map_err(|_| "CLAUDE_CONFIG_UNREADABLE")
}

/// Whether our entry is there afterwards.
fn put(path: &Path, entry: Value, refresh: bool) -> Result<bool, &'static str> {
    let mut root = read(path)?;
    let servers = root
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("CLAUDE_CONFIG_UNREADABLE")?;
    match servers.get(NAME) {
        Some(there) if *there == entry => return Ok(true),
        None if refresh => return Ok(false),
        _ => {}
    }
    servers.insert(NAME.into(), entry);
    write(path, &root)?;
    Ok(true)
}

fn take_out(path: &Path) -> Result<(), &'static str> {
    let mut root = read(path)?;
    let servers = root.get_mut("mcpServers").and_then(Value::as_object_mut);
    if servers.and_then(|servers| servers.remove(NAME)).is_none() {
        return Ok(());
    }
    write(path, &root)
}

fn write(path: &Path, root: &Map<String, Value>) -> Result<(), &'static str> {
    let replace = || -> std::io::Result<()> {
        // A settings file kept elsewhere stays there, behind its link.
        let path = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        // Only the student may read the new file: it holds the token.
        let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new("/")))?;
        serde_json::to_writer_pretty(&mut file, root)?;
        file.persist(path)?;
        Ok(())
    };
    replace().map_err(|_| "CLAUDE_CONFIG_UNWRITABLE")
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";
    const PROGRAM: &str = "/Applications/NotaBene.app/Contents/MacOS/notabene";

    fn add(home: &Path, port: u16, refresh: bool) -> Result<ClaudeApps, &'static str> {
        connect(home, Path::new(PROGRAM), port, SECRET, refresh)
    }

    fn json_of(path: &Path) -> Value {
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn both_apps_are_connected_and_left_as_they_were() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let (code, desktop) = files(home.path());
        fs::create_dir_all(desktop.parent().unwrap()).unwrap();
        let before = json!({"theme":"dark","mcpServers":{"other":{"command":"uvx"}}});
        fs::write(&code, before.to_string()).unwrap();

        let both = ClaudeApps {
            code: true,
            desktop: true,
        };
        assert_eq!(add(home.path(), 22600, false).unwrap(), both);
        let entry = &json_of(&code)["mcpServers"]["notabene"];
        assert_eq!(entry["type"], "http");
        assert_eq!(entry["url"], "http://127.0.0.1:22600/mcp");
        assert_eq!(
            entry["headers"]["Authorization"],
            format!("Bearer {SECRET}")
        );
        let entry = &json_of(&desktop)["mcpServers"]["notabene"];
        assert_eq!(entry["command"], PROGRAM);
        assert_eq!(entry["args"], json!(["--mcp-stdio", "22600"]));
        assert!(entry.get("url").is_none(), "the app would skip it");
        let mode = fs::metadata(&code).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        // Another port at the next launch.
        assert_eq!(add(home.path(), 22601, true).unwrap(), both);
        let url = &json_of(&code)["mcpServers"]["notabene"]["url"];
        assert_eq!(url, "http://127.0.0.1:22601/mcp");

        disconnect(home.path()).unwrap();
        assert_eq!(json_of(&code), before);
        assert_eq!(json_of(&desktop), json!({"mcpServers":{}}));
        // What was taken out stays out.
        assert_eq!(
            add(home.path(), 22600, true).unwrap(),
            ClaudeApps::default()
        );
        assert_eq!(json_of(&code), before);
    }

    #[test]
    fn nothing_is_written_for_an_app_that_is_not_there() {
        let home = tempfile::tempdir().unwrap();
        assert_eq!(add(home.path(), 22600, false), Err("CLAUDE_NOT_FOUND"));
        fs::create_dir(home.path().join(".claude")).unwrap();
        let apps = add(home.path(), 22600, false).unwrap();
        assert!(apps.code && !apps.desktop);
        assert!(!home.path().join("Library").exists());
    }

    #[test]
    fn a_file_it_cannot_read_is_left_alone() {
        let home = tempfile::tempdir().unwrap();
        let (code, _) = files(home.path());
        fs::write(&code, "{ not json").unwrap();
        let unreadable = Err("CLAUDE_CONFIG_UNREADABLE");
        assert_eq!(add(home.path(), 22600, false), unreadable);
        assert_eq!(disconnect(home.path()), Err("CLAUDE_CONFIG_UNREADABLE"));
        assert_eq!(fs::read_to_string(&code).unwrap(), "{ not json");
    }
}
