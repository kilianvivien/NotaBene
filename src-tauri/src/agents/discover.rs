//! Finding an engine's program. An app opened from the Finder does not have
//! the terminal's `PATH`, so the folders people install these tools in are
//! searched too. No login shell runs to learn them.
//!
//! The list and the environment come from Calqo's and DocGit's agent hosts.
use std::collections::HashSet;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::registry::{AcpEngine, AcpPresence, Engine, ENGINES};

pub fn places() -> Vec<PathBuf> {
    places_in(
        std::env::var_os("PATH").unwrap_or_default(),
        dirs::home_dir(),
    )
}

fn places_in(path: OsString, home: Option<PathBuf>) -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = std::env::split_paths(&path).collect();
    if let Some(home) = home {
        for folder in [
            ".local/bin",
            ".npm-global/bin",
            ".bun/bin",
            ".volta/bin",
            ".cargo/bin",
        ] {
            all.push(home.join(folder));
        }
        let mut nodes: Vec<PathBuf> = std::fs::read_dir(home.join(".nvm/versions/node"))
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .collect();
        // The newest Node first, by number: v9 is older than v22.
        nodes.sort_by_key(|node| std::cmp::Reverse(version(node)));
        all.extend(nodes.into_iter().map(|node| node.join("bin")));
    }
    all.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    let mut seen = HashSet::new();
    // A relative entry would depend on the folder the app was started from.
    all.retain(|folder| folder.is_absolute() && seen.insert(folder.clone()));
    all
}

fn version(node: &Path) -> Vec<u32> {
    node.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .trim_start_matches('v')
        .split('.')
        .filter_map(|part| part.parse().ok())
        .collect()
}

fn runs(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0)
}

pub fn find(name: &str, places: &[PathBuf]) -> Option<PathBuf> {
    places
        .iter()
        .map(|folder| folder.join(name))
        .find(|path| runs(path))
}

pub fn presence(engine: &Engine, places: &[PathBuf]) -> (AcpPresence, Option<PathBuf>) {
    match (find(engine.program, places), engine.behind) {
        (Some(program), _) => (AcpPresence::Installed, Some(program)),
        (None, Some((behind, _))) if find(behind, places).is_some() => {
            (AcpPresence::AdapterMissing, None)
        }
        _ => (AcpPresence::Missing, None),
    }
}

pub fn list() -> Vec<AcpEngine> {
    let places = places();
    ENGINES
        .iter()
        .map(|engine| {
            let (presence, program) = presence(engine, &places);
            AcpEngine {
                id: engine.id,
                name: engine.name,
                maker: engine.maker,
                presence,
                program: program.map(|path| path.to_string_lossy().into_owned()),
                install: engine.install,
                docs: engine.docs,
                reads_without_asking: engine.reads_without_asking,
                chats: engine.chats,
            }
        })
        .collect()
}

/// What an engine needs to start, reach its provider and find its own
/// settings. Nothing else NotaBene was started with is passed on.
const PASSED_ON: [&str; 21] = [
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "TMPDIR",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "VIBE_HOME",
    "CODEX_HOME",
    // A university network may allow nothing else out.
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
];

pub fn environment(engine: &Engine, places: &[PathBuf]) -> Vec<(String, OsString)> {
    let mut all: Vec<(String, OsString)> = PASSED_ON
        .iter()
        .filter_map(|name| Some(((*name).to_string(), std::env::var_os(name)?)))
        .collect();
    if let Ok(path) = std::env::join_paths(places) {
        all.push(("PATH".into(), path));
    }
    // NotaBene's tools are on this Mac, never behind the proxy.
    for name in ["NO_PROXY", "no_proxy"] {
        all.push((name.into(), "127.0.0.1,localhost".into()));
    }
    if let Some((behind, variable)) = engine.behind {
        // Without it the adapter runs the copy it came with.
        if let Some(program) = find(behind, places) {
            all.push((variable.into(), program.into()));
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::registry::engine;
    use std::os::unix::fs::PermissionsExt;

    fn program(folder: &Path, name: &str, mode: u32) {
        std::fs::create_dir_all(folder).unwrap();
        let path = folder.join(name);
        std::fs::write(&path, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn the_newest_node_comes_first_and_relative_folders_never_count() {
        let home = tempfile::tempdir().unwrap();
        for node in ["v9.1.0", "v22.3.0", "v20.11.1"] {
            std::fs::create_dir_all(home.path().join(".nvm/versions/node").join(node)).unwrap();
        }
        let all = places_in("bin:/usr/bin:/usr/bin".into(), Some(home.path().into()));
        assert!(all.iter().all(|folder| folder.is_absolute()));
        assert_eq!(all.iter().filter(|f| f.ends_with("usr/bin")).count(), 1);
        let nodes: Vec<_> = all
            .iter()
            .filter(|folder| folder.to_string_lossy().contains(".nvm"))
            .map(|folder| version(folder.parent().unwrap()))
            .collect();
        assert_eq!(nodes, [vec![22, 3, 0], vec![20, 11, 1], vec![9, 1, 0]]);
    }

    #[test]
    fn an_engine_without_its_adapter_is_not_called_missing() {
        let folder = tempfile::tempdir().unwrap();
        let places = [folder.path().to_path_buf()];
        let codex = engine("codex").unwrap();
        assert_eq!(presence(codex, &places).0, AcpPresence::Missing);
        program(folder.path(), "codex", 0o755);
        assert_eq!(presence(codex, &places).0, AcpPresence::AdapterMissing);
        // Present but not runnable is not installed.
        program(folder.path(), "codex-acp", 0o644);
        assert_eq!(presence(codex, &places).0, AcpPresence::AdapterMissing);
        program(folder.path(), "codex-acp", 0o755);
        assert_eq!(presence(codex, &places).0, AcpPresence::Installed);
    }

    #[test]
    fn an_engine_gets_only_the_named_variables() {
        let folder = tempfile::tempdir().unwrap();
        program(folder.path(), "codex", 0o755);
        let places = [folder.path().to_path_buf()];
        let given = environment(engine("codex").unwrap(), &places);
        for (name, _) in &given {
            assert!(
                PASSED_ON.contains(&name.as_str())
                    || ["PATH", "NO_PROXY", "no_proxy", "CODEX_PATH"].contains(&name.as_str()),
                "{name} should not reach the engine"
            );
        }
        assert!(given.iter().any(|(name, _)| name == "CODEX_PATH"));
    }
}
