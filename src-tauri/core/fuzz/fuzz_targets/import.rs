//! Any vault through the import readers and the planner: the frontmatter
//! reader, the note converter in all three flavours, the folder reader and
//! `plan_source_import`. No panic, and every planned document is one the
//! contract accepts.
//!
//! The input is split on NUL into files; each file's first line is its path.
#![no_main]

use libfuzzer_sys::fuzz_target;
use notabene_core::doc::NoteDoc;
use notabene_core::sources::folder::{read_folder, FolderFile, FolderReader};
use notabene_core::sources::note::{convert_markdown_note, ConvertInput, Flavour, Resolvers};
use notabene_core::sources::plan::{
    plan_source_import, ExistingPolicy, PlanContext, PlanScan, PlanSourceNote, PlanTag,
};
use notabene_core::sources::{collate, frontmatter::parse_frontmatter};

struct Anything;
impl Resolvers for Anything {
    fn attachment(&mut self, href: &str) -> Option<String> {
        (href.len() % 3 == 0).then(|| href.to_owned())
    }
    fn note_link(&mut self, href: &str) -> Option<String> {
        (href.len() % 2 == 0).then(|| href.to_owned())
    }
    fn host(&mut self, url: &str) -> Option<String> {
        url.split('/').nth(2).map(str::to_owned)
    }
}

struct Files<'a>(&'a [(String, String)]);
impl FolderReader for Files<'_> {
    fn text(&mut self, path: &str) -> Result<String, String> {
        self.0
            .iter()
            .find(|(known, _)| known == path)
            .map(|(_, text)| text.clone())
            .ok_or_else(|| "missing".into())
    }
    fn progress(&mut self, _: usize, _: usize) -> Result<(), String> {
        Ok(())
    }
    fn host(&mut self, _: &str) -> Option<String> {
        None
    }
}

fuzz_target!(|data: &[u8]| {
    if data.len() > 64 * 1024 {
        return;
    }
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };

    let _ = parse_frontmatter(text);
    for flavour in [Flavour::Markdown, Flavour::Obsidian, Flavour::Notion] {
        let note = convert_markdown_note(
            ConvertInput {
                text,
                flavour,
                title: "T",
            },
            &mut Anything,
        );
        assert!(note.warnings.iter().all(|warning| warning.count > 0));
    }

    let files: Vec<(String, String)> = text
        .split('\0')
        .take(32)
        .map(|file| match file.split_once('\n') {
            Some((path, body)) => (path.to_owned(), body.to_owned()),
            None => (file.to_owned(), String::new()),
        })
        .collect();
    let manifest: Vec<FolderFile> = files
        .iter()
        .map(|(path, _)| FolderFile {
            path: path.clone(),
            created_at: None,
            modified_at: None,
        })
        .collect();
    let Ok(scan) = read_folder(Flavour::Obsidian, &manifest, &collate, &mut Files(&files)) else {
        return;
    };

    let scan = PlanScan {
        label: "fuzz".into(),
        notes: scan
            .notes
            .into_iter()
            .map(|note| PlanSourceNote {
                source_key: note.source_key,
                display_path: note.display_path,
                title: note.title,
                markdown: note.markdown,
                folders: note.folders,
                tags: note
                    .tags
                    .into_iter()
                    .map(|tag| PlanTag {
                        namespace: tag.namespace,
                        name: tag.name,
                    })
                    .collect(),
                aliases: note.aliases,
                attachments: note.attachments.into_iter().map(|a| a.path).collect(),
                warnings: note.warnings,
            })
            .collect(),
        skipped: scan.skipped,
        warnings: scan.warnings,
    };
    let context = PlanContext {
        source_id: "obsidian".into(),
        imported: Vec::new(),
        titles: Vec::new(),
        existing: ExistingPolicy::Update,
    };
    let mut next = 0;
    let mut new_id = || {
        next += 1;
        format!("id-{next}")
    };
    let plan = plan_source_import(&scan, &context, &mut new_id, &collate);
    assert_eq!(plan.notes.len(), scan.notes.len());
    for note in &plan.notes {
        NoteDoc::from_json(&note.doc.to_json()).expect("a planned document is valid");
    }
});
