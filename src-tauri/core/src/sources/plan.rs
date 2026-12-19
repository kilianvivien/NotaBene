//! What an import would do, decided before anything is written
//! (`planSourceImport` in `src/lib/import/sources/plan.ts` before 1.8).
//!
//! Pure: it takes a scan and a snapshot of the library and returns a plan, so
//! the preview is exactly what the apply step will do. Four decisions live
//! here, written once for every reader:
//!
//! 1. **Which notes were imported before.** `importKey` is `{source}:{key}`,
//!    so a second import of the same vault finds last week's notes and
//!    offers update, skip or duplicate — never a silent second copy.
//! 2. **Titles stay unique.** A bare `[[Week 4]]` resolves to the first note
//!    of that title, so two imported notes called "Week 4" would make links
//!    land on the wrong one. The shallower note keeps the title, which is
//!    Obsidian's own tie-break; the other gains its folder.
//! 3. **Links get ids before the notes exist.** New notes are given their
//!    ids here, so a link to a note in the same batch carries its id from
//!    the start and never depends on a title lookup at all.
//! 4. **Changed or not.** The note's text is compared, not a stored hash.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::folder::by_depth;
use super::note::SourceTag;
use super::paths::{basename, strip_extension};
use super::{warn, Compare, Skip, Warning};
use crate::doc::NoteDoc;
use crate::doc_text::flatten_doc;
use crate::markdown::{markdown_to_doc, ResolvedLink, WikiDialect};
use crate::unicode::{collapse_whitespace, js_trim};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanTag {
    pub namespace: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSourceNote {
    pub source_key: String,
    pub display_path: String,
    pub title: String,
    pub markdown: String,
    pub folders: Vec<String>,
    pub tags: Vec<PlanTag>,
    pub aliases: Vec<String>,
    /// The identity of each picture the note uses.
    pub attachments: Vec<String>,
    pub warnings: Vec<Warning>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanScan {
    pub label: String,
    pub notes: Vec<PlanSourceNote>,
    pub skipped: Vec<Skip>,
    pub warnings: Vec<Warning>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedNoteRef {
    pub id: String,
    pub import_key: String,
    pub title: String,
    pub plain_text: String,
    pub updated_at: String,
    #[serde(default)]
    pub imported_at: Option<String>,
    #[serde(default)]
    pub trashed_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NoteTitle {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExistingPolicy {
    Update,
    Skip,
    Duplicate,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanContext {
    pub source_id: String,
    pub imported: Vec<ImportedNoteRef>,
    pub titles: Vec<NoteTitle>,
    pub existing: ExistingPolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    New,
    Changed,
    Unchanged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Create,
    Update,
    Skip,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedNote {
    /// The note's position in the scan it came from.
    pub source_index: usize,
    pub import_key: String,
    pub note_id: String,
    pub existing_id: Option<String>,
    pub base_updated_at: Option<String>,
    pub title: String,
    pub renamed: bool,
    pub status: Status,
    pub action: Action,
    pub edited_since_import: bool,
    pub doc: NoteDoc,
    pub plain_text: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCounts {
    pub new: usize,
    pub changed: usize,
    pub unchanged: usize,
    pub create: usize,
    pub update: usize,
    pub skip: usize,
    pub renamed: usize,
    pub edited_since_import: usize,
    pub images: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPlan {
    pub source_id: String,
    pub label: String,
    pub notes: Vec<PlannedNote>,
    pub skipped: Vec<Skip>,
    pub warnings: Vec<Warning>,
    pub folders: Vec<String>,
    pub tags: Vec<SourceTag>,
    pub counts: PlanCounts,
}

pub fn import_key_for(source_id: &str, note: &PlanSourceNote) -> String {
    format!("{source_id}:{}", note.source_key)
}

/// Whitespace is not a change: two conversions of the same file may differ
/// in how many blank lines they keep.
fn same_text(a: &str, b: &str) -> bool {
    js_trim(&collapse_whitespace(a, " ")) == js_trim(&collapse_whitespace(b, " "))
}

/// `stripExtension(path.replace(/^\.?\/+/, '')).toLowerCase()`.
fn path_key(path: &str) -> String {
    let rest = path.strip_prefix('.').unwrap_or(path);
    let trimmed = rest.trim_start_matches('/');
    let path = if trimmed.len() < rest.len() {
        trimmed
    } else {
        path
    };
    strip_extension(path).to_lowercase()
}

struct Draft {
    import_key: String,
    note_id: String,
    existing_id: Option<String>,
    title: String,
    renamed: bool,
    matched: Option<usize>,
}

pub fn plan_source_import(
    scan: &PlanScan,
    context: &PlanContext,
    new_id: &mut dyn FnMut() -> String,
    compare: Compare<'_>,
) -> ImportPlan {
    // The newest live note per key. A trashed import is not "already here":
    // the student threw it away, and bringing it back as new is honest.
    let mut by_key: HashMap<&str, usize> = HashMap::new();
    for (index, note) in context.imported.iter().enumerate() {
        if note.trashed_at.as_deref().map_or(true, str::is_empty) {
            by_key.entry(note.import_key.as_str()).or_insert(index);
        }
    }
    let imported = |key: &str| {
        by_key
            .get(key)
            .map(|&index| (index, &context.imported[index]))
    };

    // Titles in the library that a new note must not take. Notes this import
    // keeps (updates or skips) keep their own titles, so they are left out.
    let mut kept: HashSet<&str> = HashSet::new();
    if context.existing != ExistingPolicy::Duplicate {
        for source in &scan.notes {
            if let Some((_, matched)) = imported(&import_key_for(&context.source_id, source)) {
                kept.insert(matched.id.as_str());
            }
        }
    }
    let lower_title = |title: &str| js_trim(title).to_lowercase();
    let mut taken: HashSet<String> = context
        .titles
        .iter()
        .filter(|note| !kept.contains(note.id.as_str()))
        .map(|note| lower_title(&note.title))
        .filter(|title| !title.is_empty())
        .collect();

    let mut ordered: Vec<usize> = (0..scan.notes.len()).collect();
    ordered.sort_by(|&a, &b| {
        by_depth(
            compare,
            &scan.notes[a].display_path,
            &scan.notes[b].display_path,
        )
    });

    let mut drafts: Vec<Option<Draft>> = (0..scan.notes.len()).map(|_| None).collect();
    for &index in &ordered {
        let source = &scan.notes[index];
        let import_key = import_key_for(&context.source_id, source);
        let matched = imported(&import_key);
        if let Some((matched_index, matched)) =
            matched.filter(|_| context.existing != ExistingPolicy::Duplicate)
        {
            taken.insert(lower_title(&matched.title));
            drafts[index] = Some(Draft {
                import_key,
                note_id: matched.id.clone(),
                existing_id: Some(matched.id.clone()),
                title: matched.title.clone(),
                renamed: false,
                matched: Some(matched_index),
            });
            continue;
        }

        let trimmed = js_trim(&source.title);
        let base = if trimmed.is_empty() {
            "Untitled"
        } else {
            trimmed
        };
        let mut title = base.to_owned();
        if taken.contains(&title.to_lowercase()) && !source.folders.is_empty() {
            title = format!("{base} ({})", source.folders.join("/"));
        }
        let mut suffix = 2;
        while taken.contains(&title.to_lowercase()) {
            title = format!("{base} ({suffix})");
            suffix += 1;
        }
        taken.insert(title.to_lowercase());
        drafts[index] = Some(Draft {
            import_key,
            note_id: new_id(),
            existing_id: matched.map(|(_, note)| note.id.clone()),
            renamed: title != base,
            title,
            matched: None,
        });
    }

    // Everything a link might call a note, most specific first.
    let mut by_path: HashMap<String, &str> = HashMap::new();
    let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_alias: HashMap<String, usize> = HashMap::new();
    let mut by_title: HashMap<String, usize> = HashMap::new();
    let mut path_owner: HashMap<&str, usize> = HashMap::new();
    for &index in &ordered {
        let source = &scan.notes[index];
        by_path.insert(path_key(&source.display_path), &source.display_path);
        let name = strip_extension(basename(&source.display_path)).to_lowercase();
        by_name.entry(name).or_default().push(index);
        for alias in &source.aliases {
            by_alias.entry(alias.to_lowercase()).or_insert(index);
        }
        by_title.entry(source.title.to_lowercase()).or_insert(index);
    }
    for &index in &ordered {
        path_owner.insert(&scan.notes[index].display_path, index);
    }

    let find = |target: &str| -> Option<usize> {
        let key = path_key(target);
        if let Some(exact) = by_path.get(&key) {
            return path_owner.get(exact).copied();
        }
        let name = key.rsplit('/').next().unwrap_or(&key);
        if let Some(named) = by_name.get(name).filter(|named| !named.is_empty()) {
            // `[[Physics/Week 4]]` may be a partial path; prefer a note whose
            // path ends with it, then the shallowest of that name.
            if key.contains('/') {
                return named
                    .iter()
                    .copied()
                    .find(|&index| path_key(&scan.notes[index].display_path).ends_with(&key))
                    .or(named.first().copied());
            }
            return named.first().copied();
        }
        let lowered = js_trim(target).to_lowercase();
        by_alias
            .get(&key)
            .or_else(|| by_alias.get(&lowered))
            .or_else(|| by_title.get(&lowered))
            .copied()
    };

    let mut resolve = |target: &str| -> ResolvedLink {
        if let Some(draft) = find(target).and_then(|index| drafts[index].as_ref()) {
            return ResolvedLink {
                title: draft.title.clone(),
                note_id: Some(draft.note_id.clone()),
            };
        }
        let stripped = js_trim(strip_extension(basename(target)));
        ResolvedLink {
            title: if stripped.is_empty() {
                js_trim(target).to_owned()
            } else {
                stripped.to_owned()
            },
            note_id: None,
        }
    };

    let mut warnings: Vec<Warning> = scan.warnings.clone();
    let mut folders: Vec<String> = Vec::new();
    let mut tags: Vec<SourceTag> = Vec::new();
    let mut images: HashSet<&str> = HashSet::new();
    let mut notes: Vec<PlannedNote> = Vec::with_capacity(scan.notes.len());

    let mut by_display: Vec<usize> = (0..scan.notes.len()).collect();
    by_display.sort_by(|&a, &b| compare(&scan.notes[a].display_path, &scan.notes[b].display_path));
    for index in by_display {
        let source = &scan.notes[index];
        let draft = drafts[index].as_ref().expect("every note was drafted");
        let doc = markdown_to_doc(&source.markdown, WikiDialect::Obsidian, Some(&mut resolve));
        let plain_text = flatten_doc(&doc);

        let mut status = Status::New;
        let mut action = Action::Create;
        let mut edited_since_import = false;
        if let Some(matched) = draft.matched.map(|index| &context.imported[index]) {
            status = if same_text(&plain_text, &matched.plain_text) {
                Status::Unchanged
            } else {
                Status::Changed
            };
            edited_since_import = matched.imported_at.as_deref().is_some_and(|imported_at| {
                !imported_at.is_empty() && matched.updated_at.as_str() > imported_at
            });
            action = if context.existing == ExistingPolicy::Skip || status == Status::Unchanged {
                Action::Skip
            } else {
                Action::Update
            };
        }

        for warning in &source.warnings {
            warn(&mut warnings, &warning.code, warning.count);
        }
        if let Some(first) = source.folders.first().filter(|first| !first.is_empty()) {
            if !folders.contains(first) {
                folders.push(first.clone());
            }
        }
        for tag in &source.tags {
            let lowered = tag.name.to_lowercase();
            if !tags.iter().any(|entry| {
                entry.namespace == tag.namespace && entry.name.to_lowercase() == lowered
            }) {
                tags.push(SourceTag {
                    namespace: tag.namespace.clone(),
                    name: tag.name.clone(),
                });
            }
        }
        if action != Action::Skip {
            images.extend(source.attachments.iter().map(String::as_str));
        }
        notes.push(PlannedNote {
            source_index: index,
            import_key: draft.import_key.clone(),
            note_id: draft.note_id.clone(),
            existing_id: draft.existing_id.clone(),
            base_updated_at: draft
                .matched
                .map(|i| context.imported[i].updated_at.clone()),
            title: draft.title.clone(),
            renamed: draft.renamed,
            status,
            action,
            edited_since_import,
            doc,
            plain_text,
        });
    }
    folders.sort_by(|a, b| compare(a, b));

    let count = |predicate: &dyn Fn(&PlannedNote) -> bool| {
        notes.iter().filter(|note| predicate(note)).count()
    };
    let counts = PlanCounts {
        new: count(&|note| note.status == Status::New),
        changed: count(&|note| note.status == Status::Changed),
        unchanged: count(&|note| note.status == Status::Unchanged),
        create: count(&|note| note.action == Action::Create),
        update: count(&|note| note.action == Action::Update),
        skip: count(&|note| note.action == Action::Skip),
        renamed: count(&|note| note.renamed),
        edited_since_import: count(&|note| {
            note.action == Action::Update && note.edited_since_import
        }),
        images: images.len(),
    };
    ImportPlan {
        source_id: context.source_id.clone(),
        label: scan.label.clone(),
        notes,
        skipped: scan.skipped.clone(),
        warnings,
        folders,
        tags,
        counts,
    }
}
