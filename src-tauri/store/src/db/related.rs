//! `find_related`'s reads, from one snapshot.
//!
//! What counts as related is `notabene_core::related`. This file gathers what
//! the rules need from the database: the links both ways, the unlinked
//! mentions, the search index's candidates and the notes one link away.
//! The only step left to the caller is the optional on-device similarity
//! pass, which runs a helper process and must not hold the connection.

use std::collections::HashSet;

use notabene_core::related::{self, Candidate, Related, MAX_RELATED};
use rusqlite::Connection;

use super::model::{Note, NoteQuery};
use super::{graph, notes, DbResult, Store};

/// Search results worth reading in full.
const CANDIDATE_LIMIT: usize = 30;
/// Links worth following one step further.
const NEIGHBOUR_LIMIT: usize = 8;
/// Mentions `find_mentions` would return for the note.
const MENTION_LIMIT: usize = 500;

/// Why a note is in the answer, in the order a model reads them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reason {
    LinksTo,
    LinkedFrom,
    Mentions,
    MentionedBy,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::LinksTo => "links_to",
            Self::LinkedFrom => "linked_from",
            Self::Mentions => "mentions",
            Self::MentionedBy => "mentioned_by",
        }
    }
}

pub struct Row {
    pub note_id: String,
    pub title: String,
    pub course_id: Option<String>,
    pub reason: Reason,
}

pub struct RelatedRead {
    pub note_id: String,
    pub title: String,
    /// Links and mentions, the facts a model cannot see in the inspector.
    pub rows: Vec<Row>,
    /// The inspector's *Related notes*, before any similarity pass.
    pub related: Vec<Related>,
    /// What the sentence model is shown: the note, then each of `related`.
    pub excerpts: Vec<String>,
    /// Notes one link away, in the order the inspector would take them,
    /// enough to fill the list whatever the similarity pass removes.
    pub neighbours: Vec<Related>,
    /// What the Links tab already lists, which is never suggested again.
    pub shown: HashSet<String>,
}

impl RelatedRead {
    /// The rows after the similarity pass (`scores`, one per `related`), then
    /// those `close` in meaning, then those one link away.
    pub fn finish(self, scores: Option<&[f64]>, close: Vec<Related>) -> (Vec<Row>, Vec<Related>) {
        let mut related = match scores {
            Some(scores) if self.related.len() > 1 => related::prune(self.related, scores),
            _ => self.related,
        };
        let mut listed = self.shown;
        listed.extend(related.iter().map(|row| row.note_id.clone()));
        for neighbour in close.into_iter().chain(self.neighbours) {
            if related.len() >= MAX_RELATED {
                break;
            }
            if listed.insert(neighbour.note_id.clone()) {
                related.push(neighbour);
            }
        }
        (self.rows, related)
    }
}

/// A note that may be shown: neither put away nor a transcript, which is
/// about whatever its lecture is about and says so in a link.
fn visible(note: &Option<Note>) -> Option<&Note> {
    note.as_ref().filter(|note| {
        !note.archived && note.trashed_at.is_none() && !related::is_transcript_note(&note.doc)
    })
}

/// Both directions, as the Links tab and the graph read them.
fn linked_ids(connection: &Connection, note: &Note) -> DbResult<Vec<String>> {
    let mut ids = related::outgoing_link_ids(&note.doc);
    ids.extend(
        notes::list_backlinks_in(connection, &note.id)?
            .into_iter()
            .map(|link| link.source_id),
    );
    let mut seen = HashSet::new();
    ids.retain(|id| seen.insert(id.clone()));
    Ok(ids)
}

/// `None` for a note that does not exist or is in Trash.
pub fn read(store: &Store, note_id: &str) -> DbResult<Option<RelatedRead>> {
    store.with(|connection| {
        let tx = connection.unchecked_transaction()?;
        let result = read_in(&tx, note_id)?;
        tx.commit()?;
        Ok(result)
    })
}

fn read_in(connection: &Connection, note_id: &str) -> DbResult<Option<RelatedRead>> {
    let Some(note) = notes::get_in(connection, note_id)? else {
        return Ok(None);
    };
    if note.trashed_at.is_some() {
        return Ok(None);
    }

    // Links and mentions first, as facts. A note is listed once, for the
    // first reason found, and only while it is live.
    let mut rows = Vec::new();
    let mut seen = HashSet::from([note.id.clone()]);
    let mut push = |connection: &Connection, id: &str, reason: Reason| -> DbResult<()> {
        if seen.contains(id) {
            return Ok(());
        }
        let Some(found) = notes::get_in(connection, id)? else {
            return Ok(());
        };
        if found.archived || found.trashed_at.is_some() {
            return Ok(());
        }
        seen.insert(found.id.clone());
        rows.push(Row {
            note_id: found.id,
            title: found.title,
            course_id: found.course_id,
            reason,
        });
        Ok(())
    };
    for id in related::outgoing_link_ids(&note.doc) {
        push(connection, &id, Reason::LinksTo)?;
    }
    let backlinks = notes::list_backlinks_in(connection, &note.id)?;
    for link in &backlinks {
        push(connection, &link.source_id, Reason::LinkedFrom)?;
    }
    let graph = graph::read_in(connection, true)?;
    let mentions: Vec<_> = graph
        .mentions
        .iter()
        .filter(|edge| edge.source_id == note.id || edge.target_id == note.id)
        .collect();
    for edge in mentions.iter().take(MENTION_LIMIT) {
        if edge.source_id == note.id {
            push(connection, &edge.target_id, Reason::Mentions)?;
        } else {
            push(connection, &edge.source_id, Reason::MentionedBy)?;
        }
    }

    let empty = RelatedRead {
        note_id: note.id.clone(),
        title: note.title.clone(),
        rows: Vec::new(),
        related: Vec::new(),
        excerpts: Vec::new(),
        neighbours: Vec::new(),
        shown: HashSet::new(),
    };
    if related::is_transcript_note(&note.doc) {
        return Ok(Some(RelatedRead { rows, ..empty }));
    }

    // What the Links tab already shows is never suggested again.
    let linked = linked_ids(connection, &note)?;
    let mut shown: HashSet<String> = HashSet::from([note.id.clone()]);
    shown.extend(linked.iter().cloned());
    shown.extend(
        mentions
            .iter()
            .filter(|edge| edge.target_id == note.id)
            .map(|edge| edge.source_id.clone()),
    );

    let terms = related::key_terms(&note.title, &note.doc);
    let matches = if terms.is_empty() {
        Vec::new()
    } else {
        let keys: Vec<_> = terms.iter().map(|term| term.key.as_str()).collect();
        notes::search_in(
            connection,
            &NoteQuery {
                text: Some(keys.join(" ")),
                text_match: Some("any".into()),
                scope: Some("live".into()),
                sort: Some("relevance".into()),
                limit: Some((CANDIDATE_LIMIT + shown.len()) as i64),
                ..Default::default()
            },
        )?
    };
    let mut candidates = Vec::new();
    for found in matches {
        if shown.contains(&found.note.id) || candidates.len() >= CANDIDATE_LIMIT {
            continue;
        }
        if let Some(found) = visible(&notes::get_in(connection, &found.note.id)?) {
            candidates.push(Candidate {
                note_id: found.id.clone(),
                title: found.title.clone(),
                course_id: found.course_id.clone(),
                doc: found.doc.clone(),
            });
        }
    }
    let ranked = related::rank(note.course_id.as_deref(), &terms, &candidates);
    let mut excerpts = vec![related::excerpt(&note.title, &note.doc)];
    for row in &ranked {
        if let Some(candidate) = candidates.iter().find(|c| c.note_id == row.note_id) {
            excerpts.push(related::excerpt(&candidate.title, &candidate.doc));
        }
    }

    // One link away from something this note is linked with. Gathered past
    // what the lexical list leaves room for, since the similarity pass that
    // runs after this read may shorten it.
    let wanted = MAX_RELATED + ranked.len();
    let mut neighbours = Vec::new();
    let mut listed = shown.clone();
    for id in linked.iter().take(NEIGHBOUR_LIMIT) {
        if neighbours.len() >= wanted {
            break;
        }
        let between = notes::get_in(connection, id)?;
        let Some(between) = visible(&between) else {
            continue;
        };
        for neighbour in linked_ids(connection, between)? {
            if neighbours.len() >= wanted || !listed.insert(neighbour.clone()) {
                continue;
            }
            if let Some(found) = visible(&notes::get_in(connection, &neighbour)?) {
                neighbours.push(Related {
                    note_id: found.id.clone(),
                    title: found.title.clone(),
                    course_id: found.course_id.clone(),
                    terms: Vec::new(),
                    via: Some(between.title.clone()),
                    close: false,
                });
            }
        }
    }
    Ok(Some(RelatedRead {
        rows,
        related: ranked,
        excerpts,
        neighbours,
        shown,
        ..empty
    }))
}
