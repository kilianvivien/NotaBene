//! One engine process: a cleared environment, a private empty folder, and a
//! process group of its own so that ending it ends whatever it started.
use std::collections::{HashMap, HashSet};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use super::discover;
use super::registry::Engine;

/// How long finding out who is calling may take.
const LOOK: Duration = Duration::from_secs(5);
/// How many parents of a caller are looked at.
const DEEPEST: usize = 64;

/// The groups alive now. Quitting does not drop the tasks that own a
/// process, so the exit handler ends them from here.
#[derive(Clone, Default)]
pub struct Groups(Arc<Mutex<HashSet<u32>>>);

impl Groups {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashSet<u32>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the program at the other end of a local connection, known by
    /// its port, was started by an engine that runs for a chat. Also when that
    /// cannot be told, while one does.
    pub async fn holds(&self, port: u16) -> bool {
        let groups = self.lock().clone();
        if groups.is_empty() {
            return false;
        }
        let look = async {
            let at = format!("-iTCP@127.0.0.1:{port}");
            let (mut open, mut all) = (Command::new("/usr/sbin/lsof"), Command::new("/bin/ps"));
            open.args(["-nP", &at, "-Fp"]);
            all.args(["-axo", "pid=,ppid=,pgid="]);
            for command in [&mut open, &mut all] {
                command.stdin(Stdio::null()).kill_on_drop(true);
            }
            tokio::try_join!(open.output(), all.output()).ok()
        };
        let Ok(Some((open, all))) = tokio::time::timeout(LOOK, look).await else {
            return true;
        };
        let parents: HashMap<u32, (u32, u32)> = String::from_utf8_lossy(&all.stdout)
            .lines()
            .filter_map(|line| {
                let mut ids = line.split_whitespace().map_while(|id| id.parse().ok());
                Some((ids.next()?, (ids.next()?, ids.next()?)))
            })
            .collect();
        // Both ends are listed, and one of them is this app.
        let there: Vec<u32> = String::from_utf8_lossy(&open.stdout)
            .lines()
            .filter_map(|line| line.strip_prefix('p')?.parse().ok())
            .filter(|pid| *pid != std::process::id())
            .collect();
        // A program it started may have a group of its own by now.
        let mut line = there.iter().flat_map(|pid| {
            std::iter::successors(Some(*pid), |pid| Some(parents.get(pid)?.0))
                .take(DEEPEST)
                .filter_map(|pid| Some(parents.get(&pid)?.1))
        });
        there.is_empty() || line.any(|group| groups.contains(&group))
    }

    #[cfg(test)]
    pub fn add(&self, group: u32) {
        self.lock().insert(group);
    }

    pub fn end_all(&self) {
        for group in self.lock().drain() {
            end(group);
        }
    }
}

fn end(group: u32) {
    // SAFETY: `killpg` takes no pointers. A group is listed only while its
    // leader has not been waited for, so the number still belongs to it.
    unsafe {
        libc::killpg(group as libc::pid_t, libc::SIGKILL);
    }
}

pub struct Process {
    child: Child,
    group: u32,
    groups: Groups,
    pub folder: PathBuf,
    keep: bool,
}

impl Process {
    /// Start `program` in `folder`, which only this user can read. With `keep`
    /// it belongs to a chat and may be there already; without, it is made for
    /// this process and deleted with it.
    pub fn start(
        engine: &Engine,
        program: &Path,
        places: &[PathBuf],
        folder: PathBuf,
        keep: bool,
        groups: &Groups,
    ) -> Result<(Self, ChildStdin, ChildStdout), &'static str> {
        if let Some(parent) = folder.parent() {
            std::fs::create_dir_all(parent).map_err(|_| "ACP_STORAGE")?;
        }
        let made = std::fs::DirBuilder::new().mode(0o700).create(&folder);
        // A link in its place could lead anywhere.
        let there = std::fs::symlink_metadata(&folder).is_ok_and(|found| found.is_dir());
        if made.is_err() && !(keep && there) {
            return Err("ACP_STORAGE");
        }
        let started = Command::new(program)
            .args(engine.args)
            .env_clear()
            .envs(discover::environment(engine, places))
            .current_dir(&folder)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // It can quote a note, so it is neither read nor kept.
            .stderr(Stdio::null())
            .spawn();
        let Ok(mut child) = started else {
            if made.is_ok() {
                let _ = std::fs::remove_dir_all(&folder);
            }
            return Err("ACP_MISSING");
        };
        let group = child.id().expect("a process that was just started");
        let (input, output) = (child.stdin.take(), child.stdout.take());
        groups.lock().insert(group);
        let process = Self {
            child,
            group,
            groups: groups.clone(),
            folder,
            keep,
        };
        Ok((
            process,
            input.expect("stdin is piped"),
            output.expect("stdout is piped"),
        ))
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // Nothing here waits for the child, so even one that already ended
        // keeps its number until Tokio collects it after this.
        if self.groups.lock().remove(&self.group) {
            end(self.group);
        }
        let _ = self.child.start_kill();
        if !self.keep {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::registry::engine;
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, BufReader};

    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only asks whether the process exists.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    async fn gone(pid: i32) -> bool {
        for _ in 0..100 {
            if !alive(pid) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    /// A stand-in that starts a process of its own and says its number.
    async fn parent(groups: &Groups, root: &Path) -> (Process, i32) {
        let program = root.join("stand-in");
        std::fs::write(&program, "#!/bin/sh\nsleep 300 &\necho $!\nwait\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (process, _input, output) = Process::start(
            engine("vibe").unwrap(),
            &program,
            &["/usr/bin".into(), "/bin".into()],
            root.join("chats/one"),
            false,
            groups,
        )
        .unwrap();
        let line = BufReader::new(output).lines().next_line().await.unwrap();
        (process, line.unwrap().parse().unwrap())
    }

    #[tokio::test]
    async fn an_engine_is_started_with_its_own_arguments() {
        let root = tempfile::tempdir().unwrap();
        let program = root.path().join("agy");
        std::fs::write(&program, "#!/bin/sh\necho \"$@\"\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (_process, _input, output) = Process::start(
            engine("antigravity").unwrap(),
            &program,
            &["/usr/bin".into(), "/bin".into()],
            root.path().join("chats/one"),
            false,
            &Groups::default(),
        )
        .unwrap();
        let line = BufReader::new(output).lines().next_line().await.unwrap();
        assert_eq!(line.unwrap(), "acp --process-per-session");
    }

    #[tokio::test]
    async fn dropping_an_engine_ends_what_it_started_and_deletes_its_folder() {
        let root = tempfile::tempdir().unwrap();
        let groups = Groups::default();
        let (process, child) = parent(&groups, root.path()).await;
        let folder = process.folder.clone();
        let mode = std::fs::metadata(&folder).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        assert!(alive(child));
        drop(process);
        assert!(gone(child).await, "the engine's own child outlived it");
        assert!(!folder.exists());
        assert!(groups.lock().is_empty());
    }

    #[tokio::test]
    async fn quitting_ends_an_engine_nobody_dropped() {
        let root = tempfile::tempdir().unwrap();
        let groups = Groups::default();
        let (_process, child) = parent(&groups, root.path()).await;
        groups.end_all();
        assert!(gone(child).await);
    }
}
