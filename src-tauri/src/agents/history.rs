//! The chats kept on this Mac: one file each in app data, by library, and the
//! folder its engine works in. They can quote notes, so only this user can
//! read them, and they are no part of the library: nothing that makes a backup
//! or an export knows of them.
use std::collections::HashMap;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

use notabene_core::note::undo::run::{Kept, Restored, RunJournal};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::context;
use super::registry;
use super::session::{State, View};
use super::transcript::{Answer, Body, Line, Notice, Progress};

/// Beside the library when that is in its usual place, and never in it.
pub const CHATS_DIR: &str = "agent-chats";
const VERSION: u32 = 1;
/// A file past this is not one of ours.
const LARGEST: u64 = 256 * 1024 * 1024;
const LONGEST_TITLE: usize = 90;

/// A chat as it is written down. What can be made again (the port, the token,
/// the permission for the whole chat) is not in it.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub version: u32,
    pub id: String,
    pub engine: String,
    pub title: String,
    pub updated_at: String,
    /// The engine's own name for the conversation.
    pub session: Option<String>,
    /// What the engine called NotaBene's tools, so that it still finds them.
    pub alias: String,
    /// A turn was under way.
    pub working: bool,
    pub aside: Vec<String>,
    /// What each turn changed, for its undo.
    pub journals: HashMap<String, RunJournal>,
    pub lines: Vec<Line>,
}

/// The file without its lines, for the list.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    version: u32,
    id: String,
    engine: String,
    title: String,
    updated_at: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpSavedChat {
    pub id: String,
    pub engine: String,
    pub title: String,
    pub updated_at: String,
}

/// What the chats of every library take up on this Mac.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct AcpChatStorage {
    pub count: usize,
    pub bytes: u64,
}

/// The name of a chat is also that of its file and its folder, so one that
/// comes from the window is looked at first.
fn is_id(id: &str) -> bool {
    id.strip_prefix("chat-").is_some_and(|rest| {
        rest.len() == 32
            && rest
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

pub fn new_id() -> String {
    format!("chat-{:032x}", rand::random::<u128>())
}

fn private(folder: &Path) -> std::io::Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(folder)
}

/// Where one chat is kept.
#[derive(Clone, Debug)]
pub struct Place {
    file: PathBuf,
    /// Where its engine works. The engine finds the conversation again only
    /// from the same folder, so it stays as long as the chat does.
    pub folder: PathBuf,
}

fn gone(result: std::io::Result<()>) -> Result<(), &'static str> {
    match result {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err("ACP_STORAGE"),
        _ => Ok(()),
    }
}

impl Place {
    /// Whole or not at all: a crash leaves the file that was there.
    pub fn write(&self, chat: &Saved) -> Result<(), &'static str> {
        let write = || -> std::io::Result<()> {
            let folder = self.file.parent().expect("a file in a folder");
            private(folder)?;
            let mut file = tempfile::NamedTempFile::new_in(folder)?;
            file.as_file()
                .set_permissions(std::fs::Permissions::from_mode(0o600))?;
            file.write_all(&serde_json::to_vec(chat)?)?;
            file.as_file().sync_data()?;
            file.persist(&self.file)?;
            Ok(())
        };
        write().map_err(|_| "ACP_STORAGE")
    }

    pub(super) fn read(&self) -> Result<Saved, &'static str> {
        let size = std::fs::metadata(&self.file).map_err(|_| "ACP_UNREADABLE")?;
        if size.len() > LARGEST {
            return Err("ACP_UNREADABLE");
        }
        let bytes = std::fs::read(&self.file).map_err(|_| "ACP_UNREADABLE")?;
        let chat: Saved = serde_json::from_slice(&bytes).map_err(|_| "ACP_UNREADABLE")?;
        if chat.version != VERSION {
            return Err("ACP_UNREADABLE");
        }
        Ok(chat.settled())
    }

    pub fn delete(&self) -> Result<(), &'static str> {
        // The folder first: without the file nobody would look for it again.
        gone(std::fs::remove_dir_all(&self.folder))?;
        gone(std::fs::remove_file(&self.file))
    }
}

/// The chats of one library.
#[derive(Clone)]
pub struct Shelf {
    /// Of every library.
    root: PathBuf,
    library: String,
    workspace: PathBuf,
}

impl Shelf {
    pub fn new(app_data: &Path, library: &Path, workspace: PathBuf) -> Self {
        let name = Sha256::digest(library.to_string_lossy().as_bytes());
        Self {
            root: app_data.join(CHATS_DIR),
            library: format!("{name:x}")[..16].into(),
            workspace,
        }
    }

    pub fn place(&self, id: &str) -> Result<Place, &'static str> {
        if !is_id(id) {
            return Err("ACP_UNREADABLE");
        }
        Ok(Place {
            file: self.root.join(&self.library).join(format!("{id}.json")),
            folder: self.workspace.join(id),
        })
    }

    /// Newest first. A file that cannot be read is left out, and still counted
    /// and cleared with the others.
    pub fn list(&self) -> Vec<AcpSavedChat> {
        let entries = std::fs::read_dir(self.root.join(&self.library));
        let mut chats: Vec<_> = entries
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                let small = entry.metadata().is_ok_and(|file| file.len() <= LARGEST);
                let named = is_id(path.file_stem()?.to_str()?) && path.extension()? == "json";
                if !small || !named {
                    return None;
                }
                let chat: Header = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
                let ours = chat.version == VERSION && path.file_stem()?.to_str()? == chat.id;
                ours.then_some(AcpSavedChat {
                    id: chat.id,
                    engine: chat.engine,
                    title: chat.title,
                    updated_at: chat.updated_at,
                })
            })
            .collect();
        chats.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        chats
    }

    pub fn read(&self, id: &str) -> Result<Saved, &'static str> {
        let chat = self.place(id)?.read()?;
        (chat.id == id).then_some(chat).ok_or("ACP_UNREADABLE")
    }

    /// The working folders NotaBene made, those of chats that are gone too.
    fn folders(&self) -> Vec<PathBuf> {
        let entries = std::fs::read_dir(&self.workspace).into_iter().flatten();
        entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .map(|entry| entry.path())
            .filter(|path| {
                let name = path.file_name().and_then(|name| name.to_str());
                name.is_some_and(is_id)
            })
            .collect()
    }

    /// Of every library, one that was moved or deleted included: nothing else
    /// would ever show those again.
    pub fn storage(&self) -> AcpChatStorage {
        let mut found = AcpChatStorage::default();
        let libraries = std::fs::read_dir(&self.root).into_iter().flatten();
        for library in libraries.flatten() {
            let files = std::fs::read_dir(library.path()).into_iter().flatten();
            for file in files.flatten() {
                let Ok(size) = file.metadata() else { continue };
                found.bytes += size.len();
                found.count +=
                    usize::from(file.path().extension().is_some_and(|ext| ext == "json"));
            }
        }
        let folders = self.folders();
        found.bytes += folders.iter().map(|path| size_of(path)).sum::<u64>();
        found
    }

    pub fn clear(&self) -> Result<(), &'static str> {
        for folder in self.folders() {
            gone(std::fs::remove_dir_all(folder))?;
        }
        gone(std::fs::remove_dir_all(&self.root))
    }
}

/// Links are not followed.
fn size_of(folder: &Path) -> u64 {
    let entries = std::fs::read_dir(folder).into_iter().flatten().flatten();
    entries
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => size_of(&entry.path()),
            _ => entry.metadata().map_or(0, |file| file.len()),
        })
        .sum()
}

/// The first line of what the student first said.
pub fn title(lines: &[Line]) -> String {
    let first = lines.iter().find_map(|line| match &line.body {
        Body::Student { text } => text.lines().find(|line| !line.trim().is_empty()),
        _ => None,
    });
    context::short(first.unwrap_or_default().trim(), LONGEST_TITLE)
}

impl Saved {
    pub fn new(id: &str, engine: &str, alias: &str) -> Self {
        Self {
            version: VERSION,
            id: id.into(),
            engine: engine.into(),
            title: String::new(),
            updated_at: crate::commands::now(),
            session: None,
            alias: alias.into(),
            working: false,
            aside: Vec::new(),
            journals: HashMap::new(),
            lines: Vec::new(),
        }
    }

    /// As it is when nobody is at work on it. The app may have ended in the
    /// middle of a turn, and no card of then can be answered now.
    fn settled(mut self) -> Self {
        let mut unanswered = false;
        for line in &mut self.lines {
            match &mut line.body {
                Body::Tool { progress, .. } if *progress == Progress::Running => {
                    *progress = Progress::Stopped;
                }
                Body::Ask { answer, .. } | Body::Change { answer, .. }
                    if matches!(answer, Answer::Open | Answer::Late) =>
                {
                    unanswered |= *answer == Answer::Late;
                    *answer = Answer::Withdrawn;
                }
                _ => {}
            }
        }
        if unanswered {
            self.aside.push("The student left without answering a change you had stopped waiting for. It was not made.".into());
        }
        if std::mem::take(&mut self.working) {
            let run_id = self.lines.iter().rev().find_map(|line| line.run_id.clone());
            self.add(
                run_id,
                Body::Notice {
                    notice: Notice::Stopped,
                    detail: String::new(),
                },
            );
        }
        self
    }

    fn add(&mut self, run_id: Option<String>, body: Body) {
        let id = self.lines.iter().map(|line| line.id).max().unwrap_or(0) + 1;
        self.lines.push(Line { id, run_id, body });
    }

    /// As `Chat::undone`, for a chat whose engine does not run.
    pub fn undone(&mut self, run_id: &str, restored: Restored, kept: Vec<Kept>) {
        self.journals.remove(run_id);
        self.aside.push(context::undone(&kept));
        let (undone, restored) = (run_id.into(), Some(restored));
        self.add(
            None,
            Body::Undone {
                undone,
                restored,
                kept,
            },
        );
        self.updated_at = crate::commands::now();
    }

    /// To be read. An older version than any of the chat once it goes on.
    pub fn view(self) -> Result<View, &'static str> {
        let engine = registry::engine(&self.engine).ok_or("ACP_UNREADABLE")?;
        Ok(View {
            id: self.id,
            engine: engine.id,
            name: engine.name,
            version: 0,
            state: State::Saved,
            error: None,
            unsaved: false,
            sign_in: Vec::new(),
            options: Vec::new(),
            waiting: Vec::new(),
            lines: self.lines,
        })
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    pub fn shelf(root: &Path) -> Shelf {
        Shelf::new(&root.join("data"), &root.join("library"), root.join("work"))
    }

    fn said(id: &str, text: &str, at: &str) -> Saved {
        let mut chat = Saved::new(id, "vibe", "nb1");
        chat.add(Some("one".into()), Body::Student { text: text.into() });
        chat.title = title(&chat.lines);
        chat.updated_at = at.into();
        chat
    }

    #[test]
    fn chats_are_listed_by_library_and_deleted_with_their_folder() {
        let root = tempfile::tempdir().unwrap();
        let here = shelf(root.path());
        let there = Shelf::new(
            &root.path().join("data"),
            &root.path().join("other"),
            root.path().join("work"),
        );
        let (old, new, other) = (new_id(), new_id(), new_id());
        for (shelf, id, text, at) in [
            (&here, &old, "\n  First line \nSecond", "2027-01-01"),
            (&here, &new, "Later", "2027-01-02"),
            (&there, &other, "Elsewhere", "2027-01-03"),
        ] {
            let place = shelf.place(id).unwrap();
            place.write(&said(id, text, at)).unwrap();
            std::fs::create_dir_all(&place.folder).unwrap();
            std::fs::write(place.folder.join("made"), "12345").unwrap();
        }
        let titles = |shelf: &Shelf| -> Vec<String> {
            let chats = shelf.list().into_iter();
            chats.map(|chat| chat.title).collect()
        };
        assert_eq!(titles(&here), ["Later", "First line"]);
        assert_eq!(titles(&there), ["Elsewhere"]);
        assert!(here.read(&other).is_err());

        let place = here.place(&old).unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&place.file), 0o600);
        assert_eq!(mode(place.file.parent().unwrap()), 0o700);
        place.delete().unwrap();
        place.delete().unwrap();
        assert!(!place.folder.exists() && !place.file.exists());
        assert_eq!(titles(&here), ["Later"]);

        // Clearing reaches the other library, and nothing that is not a chat's.
        std::fs::create_dir_all(root.path().join("work/mine")).unwrap();
        let storage = here.storage();
        assert!(storage.count == 2 && storage.bytes > 10);
        here.clear().unwrap();
        here.clear().unwrap();
        assert_eq!(there.storage(), AcpChatStorage::default());
        assert!(root.path().join("work/mine").exists());
    }

    #[test]
    fn a_name_from_the_window_cannot_leave_the_folder() {
        let root = tempfile::tempdir().unwrap();
        let shelf = shelf(root.path());
        for id in [
            "",
            "chat-",
            "../settings",
            "chat-../../settings",
            "chat-0123456789ABCDEF0123456789ABCDEF",
        ] {
            assert!(shelf.place(id).is_err(), "{id}");
        }
        assert!(shelf.place(&new_id()).is_ok());
    }

    #[test]
    fn a_file_from_another_version_or_that_is_broken_is_not_read() {
        let root = tempfile::tempdir().unwrap();
        let shelf = shelf(root.path());
        let (newer, broken) = (new_id(), new_id());
        let mut chat = said(&newer, "Hello", "2027-01-01");
        chat.version = VERSION + 1;
        shelf.place(&newer).unwrap().write(&chat).unwrap();
        std::fs::write(shelf.place(&broken).unwrap().file, "{").unwrap();
        assert!(shelf.list().is_empty());
        for id in [&newer, &broken] {
            assert_eq!(shelf.read(id).unwrap_err(), "ACP_UNREADABLE");
        }
        assert_eq!(shelf.storage().count, 2, "they can still be cleared");
    }

    #[test]
    fn what_was_under_way_when_the_app_ended_is_over() {
        let root = tempfile::tempdir().unwrap();
        let place = shelf(root.path()).place(&new_id()).unwrap();
        let mut chat = said("any", "Hello", "2027-01-01");
        chat.working = true;
        let run = Some("one".to_string());
        for (answer, n) in [(Answer::Open, 1), (Answer::Late, 2), (Answer::Done, 3)] {
            let card = json!({"id":format!("change-{n}"),"tool":"update_note","always":false,
                "change":{"notes":[],"task":null,"courses":[],"hunks":[],"arguments":{}}});
            let card = serde_json::from_value(card).unwrap();
            let error = None;
            chat.add(
                run.clone(),
                Body::Change {
                    card,
                    answer,
                    error,
                },
            );
        }
        place.write(&chat).unwrap();
        let chat = place.read().unwrap();
        let bodies = serde_json::to_value(&chat.lines).unwrap();
        let answers: Vec<_> = (1..4).map(|n| &bodies[n]["body"]["answer"]).collect();
        assert_eq!(answers, ["withdrawn", "withdrawn", "done"]);
        assert_eq!(bodies[4]["body"]["notice"], "stopped");
        assert!(!chat.working && chat.aside.len() == 1);
    }
}
