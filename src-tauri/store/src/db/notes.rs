//! Note reads and writes.
//!
//! The query builder below is the hot path of the whole app — it backs the note
//! list, every sidebar view, the search box, and the `search_notes` MCP tool.
//! It composes one SQL statement with bound parameters rather than filtering in
//! Rust, so a 10 000-note library stays an index lookup.
pub mod mentions;

use notabene_core::note::batch::{NoteBatch, NoteBatchError};
use notabene_core::note::{NewNote, NotePosition, NoteSelection, SelectionPlan};
use rusqlite::{params_from_iter, types::Value as SqlValue, Connection, OptionalExtension, Row};

use super::model::{
    Backlink, Course, ImportedNote, Note, NoteMatch, NoteQuery, NoteSearchTerm, NoteSummary,
    NoteTitle, Snapshot, SnapshotMeta, SnapshotRetentionPolicy, Tag,
};
use super::{DbError, DbResult, Store};

fn row_to_summary(row: &Row<'_>) -> rusqlite::Result<NoteSummary> {
    Ok(NoteSummary {
        id: row.get("id")?,
        course_id: row.get("course_id")?,
        section_id: row.get("section_id")?,
        title: row.get("title")?,
        tag_ids: Vec::new(), // filled in by the caller, one query for all rows
        pinned: row.get::<_, i64>("pinned")? != 0,
        archived: row.get::<_, i64>("archived")? != 0,
        trashed_at: row.get("trashed_at")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        order: row.get("order")?,
        snippet: row.get("snippet_text")?,
        semantic_block: None,
        pdf_hit: match row.get::<_, Option<String>>("pdf_id")? {
            Some(attachment_id) => Some(super::model::PdfHit {
                attachment_id,
                page: row.get("pdf_page")?,
            }),
            None => None,
        },
    })
}

/// How the words of a free-text query combine.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum TextMatch {
    /// Every word must appear. The note list, the palette and the MCP search
    /// tool all want this: a search box narrows as you type.
    All,
    /// Any word may match, and `bm25` sorts out which note answered best. Only
    /// retrieval wants this — a question is not a filter.
    Any,
}

use notabene_core::search::NOTE_BM25_WEIGHTS as BM25_WEIGHTS;

pub fn query(store: &Store, query: &NoteQuery) -> DbResult<Vec<NoteSummary>> {
    store.with(|connection| query_in(connection, query))
}

fn query_in(connection: &Connection, query: &NoteQuery) -> DbResult<Vec<NoteSummary>> {
    let (sql, binds) = build_note_query(query, Projection::List)?;
    let mut statement = connection.prepare(&sql)?;
    let rows = statement
        .query_map(params_from_iter(binds.iter()), row_to_summary)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    attach_tags(connection, rows)
}

/// Resolve MCP names and read summaries from one snapshot. An unknown
/// course or tag must never silently widen a search to the whole library.
pub fn query_text(store: &Store, input: &str, limit: u32) -> DbResult<Vec<NoteSummary>> {
    query_resolved(store, input, limit, false, |_| None)
}

pub fn query_hybrid<'a>(
    store: &Store,
    input: &str,
    limit: u32,
    embed: impl FnOnce(&NoteQuery) -> Option<(&'a str, super::semantic::Embedding)>,
) -> DbResult<Vec<NoteSummary>> {
    query_resolved(store, input, limit, true, embed)
}

fn query_resolved<'a>(
    store: &Store,
    input: &str,
    limit: u32,
    pages: bool,
    embed: impl FnOnce(&NoteQuery) -> Option<(&'a str, super::semantic::Embedding)>,
) -> DbResult<Vec<NoteSummary>> {
    let parsed = notabene_core::search::parse(input);
    let mut query = NoteQuery {
        pdf_pages: pages.then_some(true),
        text: parsed.text,
        text_expression: parsed.text_expression,
        has: (!parsed.has.is_empty()).then_some(parsed.has),
        created_after: parsed.created_after,
        created_before: parsed.created_before,
        pinned: parsed.pinned,
        scope: parsed.scope,
        limit: Some(limit.into()),
        ..Default::default()
    };
    let read = |connection: &Connection| {
        let tx = connection.unchecked_transaction()?;
        let mut courses = std::collections::HashMap::new();
        let mut tags = std::collections::HashMap::new();
        // Keep the first match in library order, just like the agent's lookup.
        if parsed.unresolved.iter().any(|f| f.key == "course") {
            for course in super::organization::list_courses_in(&tx)? {
                courses
                    .entry(course.name.to_lowercase())
                    .or_insert(course.id);
            }
        }
        if parsed.unresolved.iter().any(|f| f.key != "course") {
            for tag in super::organization::list_tags_in(&tx)? {
                tags.entry((tag.namespace, tag.name.to_lowercase()))
                    .or_insert(tag.id);
            }
        }
        for filter in parsed.unresolved {
            let name = filter.value.to_lowercase();
            if filter.key == "course" {
                let Some(id) = courses.get(&name) else {
                    return Ok(vec![]);
                };
                query.course_id = Some(Some(id.clone()));
            } else {
                let namespace = (filter.key != "tag").then_some(filter.key);
                let Some(id) = tags.get(&(namespace, name)) else {
                    return Ok(vec![]);
                };
                query.tag_ids.get_or_insert_with(Vec::new).push(id.clone());
            }
        }
        let mut rows = query_in(&tx, &query)?;
        let room = (limit as usize).saturating_sub(rows.len());
        // Hybrid queries own a separate read snapshot. Avoid starting the
        // helper when the names failed resolution or text filled the page.
        if room > 0 {
            if let Some((model, embedding)) = embed(&query) {
                rows.extend(super::semantic::search_in(
                    &tx, &query, model, &embedding, room,
                )?);
            }
        }
        tx.commit()?;
        Ok(rows)
    };
    if pages {
        super::semantic::with_reader(store, read)
    } else {
        store.with(read)
    }
}

pub fn count(store: &Store, query: &NoteQuery) -> DbResult<i64> {
    store.with(|connection| {
        let (sql, binds) = build_note_query(query, Projection::Count)?;
        Ok(connection.query_row(&sql, params_from_iter(binds.iter()), |row| row.get(0))?)
    })
}

/// The same query, ranked and scored.
///
/// Retrieval needs three things the note list does not: OR matching, a score it
/// can fuse with other signals, and an order that ignores whether a note is
/// pinned. Rather than a second query builder that would drift from the first
/// on every new filter, both share [`build_note_query`] and differ only in the
/// projection and the ordering.
pub fn search(store: &Store, query: &NoteQuery) -> DbResult<Vec<NoteMatch>> {
    store.with(|connection| search_in(connection, query))
}

pub(crate) fn search_in(connection: &Connection, query: &NoteQuery) -> DbResult<Vec<NoteMatch>> {
    let (sql, binds) = build_note_query(query, Projection::Ranked)?;
    let mut statement = connection.prepare(&sql)?;
    let rows = statement
        .query_map(params_from_iter(binds.iter()), |row| {
            Ok((row_to_summary(row)?, row.get::<_, f64>("score")?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let (summaries, scores): (Vec<NoteSummary>, Vec<f64>) = rows.into_iter().unzip();
    Ok(attach_tags(connection, summaries)?
        .into_iter()
        .zip(scores)
        .map(|(note, score)| NoteMatch { note, score })
        .collect())
}

#[derive(PartialEq)]
enum Projection {
    List,
    Ranked,
    Count,
    Ids,
}

/// One statement for all entry points, so a filter added for the note list is
/// a filter retrieval gets too.
fn build_note_query(
    query: &NoteQuery,
    projection: Projection,
) -> DbResult<(String, Vec<SqlValue>)> {
    {
        let ranked = projection == Projection::Ranked;
        let counting = matches!(projection, Projection::Count | Projection::Ids);
        let text_filter = note_text_filter(query);
        if ranked && text_filter.is_none() {
            return Err(DbError::Other(
                "SEARCH_REQUIRES_TEXT: a ranked search needs something to rank".into(),
            ));
        }
        let has_text = matches!(text_filter, Some(NoteTextFilter::Match(_)));
        let pages = !ranked && query.pdf_pages == Some(true);
        let page_fields = if pages && has_text {
            "hit.pdf_id, hit.pdf_page"
        } else {
            "NULL AS pdf_id, NULL AS pdf_page"
        };
        let snippet = match (ranked, has_text) {
            (false, true) if pages => "hit.excerpt",
            // A citation chip wants prose, not `<mark>` — nothing downstream of
            // the ranked path parses highlights, and it wants more of the note.
            (true, true) => "snippet(notes_fts, 1, '', '', ' … ', 64)",
            (false, true) => "snippet(notes_fts, 1, '<mark>', '</mark>', ' … ', 32)",
            (_, false) => "substr(n.plain_text, 1, 200)",
        };
        let score = match (ranked, has_text) {
            (true, true) => {
                // SQLite's bm25 is more-negative-is-better, while retrieval
                // expects larger scores to mean closer.
                let [title, body, tags, course, attachments] = BM25_WEIGHTS;
                format!(
                    ", -bm25(notes_fts, {title}, {body}, {tags}, {course}, {attachments}) AS score"
                )
            }
            (true, false) => ", 0.0 AS score".into(),
            (false, _) => String::new(),
        };
        let mut sql = if projection == Projection::Ids {
            "SELECT n.id FROM notes n".to_owned()
        } else if counting {
            "SELECT count(*) FROM notes n".to_owned()
        } else {
            format!(
                "SELECT n.id, n.course_id, n.section_id, n.title, n.pinned, \
             n.archived, n.trashed_at, n.created_at, n.updated_at, n.\"order\", \
             {page_fields}, {snippet} AS snippet_text{score} FROM notes n"
            )
        };
        let mut clauses: Vec<String> = Vec::new();
        let mut binds: Vec<SqlValue> = Vec::new();

        match text_filter {
            Some(NoteTextFilter::Match(expression)) if pages && counting => {
                // A count needs neither snippets nor per-note ranking.
                sql.push_str(" JOIN (
                    SELECT rowid AS note_row FROM notes_fts WHERE notes_fts MATCH ?
                    UNION
                    SELECT owner.rowid FROM pdf_fts JOIN pdf_pages p ON p.id=pdf_fts.rowid
                    JOIN attachments a ON a.id=p.attachment_id JOIN notes owner ON owner.id=a.note_id
                    WHERE pdf_fts MATCH ?
                ) hit ON hit.note_row=n.rowid");
                binds.extend([
                    SqlValue::Text(expression.clone()),
                    SqlValue::Text(expression),
                ]);
            }
            Some(NoteTextFilter::Match(expression)) if pages => {
                // Pick one row per note before applying pagination. A direct note
                // match wins, otherwise take the best matching page. Materialize
                // before the window function: FTS auxiliary functions need their cursor.
                sql.push_str(" JOIN (
                    WITH matches AS MATERIALIZED (
                        SELECT rowid AS note_row, NULL AS pdf_id, NULL AS pdf_page,
                            rank AS relevance, snippet(notes_fts, 1, '<mark>', '</mark>', ' … ', 32) AS excerpt
                        FROM notes_fts WHERE notes_fts MATCH ?
                        UNION ALL
                        SELECT owner.rowid, a.id, p.page, pdf_fts.rank,
                            substr(snippet(pdf_fts, 0, '<mark>', '</mark>', ' … ', 32),1,2048)
                        FROM pdf_fts JOIN pdf_pages p ON p.id=pdf_fts.rowid
                        JOIN attachments a ON a.id=p.attachment_id
                        JOIN notes owner ON owner.id=a.note_id WHERE pdf_fts MATCH ?
                    )
                    SELECT *, row_number() OVER (PARTITION BY note_row ORDER BY pdf_id IS NOT NULL, relevance, pdf_id, pdf_page) AS choice
                    FROM matches
                ) hit ON hit.note_row=n.rowid AND hit.choice=1");
                binds.extend([
                    SqlValue::Text(expression.clone()),
                    SqlValue::Text(expression),
                ]);
            }
            Some(NoteTextFilter::Match(expression)) => {
                sql.push_str(" JOIN notes_fts ON notes_fts.rowid = n.rowid");
                clauses.push("notes_fts MATCH ?".into());
                binds.push(SqlValue::Text(expression));
            }
            // FTS5's NOT needs a positive left operand. Without one, take the
            // complement of the excluded matches within the ordinary filters.
            Some(NoteTextFilter::Exclude(expression)) => {
                if pages {
                    clauses.push("n.id NOT IN (SELECT a.note_id FROM pdf_fts JOIN pdf_pages p ON p.id=pdf_fts.rowid JOIN attachments a ON a.id=p.attachment_id WHERE pdf_fts MATCH ?)".into());
                    binds.push(SqlValue::Text(expression.clone()));
                }
                clauses.push(
                    "n.rowid NOT IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?)".into(),
                );
                binds.push(SqlValue::Text(expression));
            }
            None => {}
        }

        match query.scope.as_deref().unwrap_or("live") {
            "archived" => {
                clauses.push("n.archived = 1".into());
                clauses.push("n.trashed_at IS NULL".into());
            }
            "trashed" => clauses.push("n.trashed_at IS NOT NULL".into()),
            "all" => {}
            _ => {
                clauses.push("n.archived = 0".into());
                clauses.push("n.trashed_at IS NULL".into());
            }
        }

        if let Some(course_id) = &query.course_id {
            match course_id {
                Some(id) => {
                    clauses.push("n.course_id = ?".into());
                    binds.push(SqlValue::Text(id.clone()));
                }
                // Explicit null: the inbox.
                None => clauses.push("n.course_id IS NULL".into()),
            }
        }

        if let Some(Some(section_id)) = &query.section_id {
            clauses.push("n.section_id = ?".into());
            binds.push(SqlValue::Text(section_id.clone()));
        }

        if let Some(pinned) = query.pinned {
            clauses.push("n.pinned = ?".into());
            binds.push(SqlValue::Integer(i64::from(pinned)));
        }

        if let Some(after) = &query.created_after {
            clauses.push("n.created_at >= ?".into());
            binds.push(SqlValue::Text(after.clone()));
        }

        if let Some(before) = &query.created_before {
            clauses.push("n.created_at <= ?".into());
            binds.push(SqlValue::Text(before.clone()));
        }

        for feature in query.has.iter().flatten() {
            match feature.as_str() {
                "image" => clauses.push("n.has_image = 1".into()),
                "drawing" => clauses.push("n.has_drawing = 1".into()),
                "table" => clauses.push("n.has_table = 1".into()),
                "attachment" => clauses
                    .push("EXISTS (SELECT 1 FROM attachments a WHERE a.note_id = n.id)".into()),
                _ => {}
            }
        }

        // Every requested tag must be present, not just one of them — a
        // student filtering by two tags means the intersection.
        if let Some(tag_ids) = query.tag_ids.as_ref().filter(|ids| !ids.is_empty()) {
            let placeholders = vec!["?"; tag_ids.len()].join(", ");
            clauses.push(format!(
                "(SELECT COUNT(*) FROM note_tags t WHERE t.note_id = n.id AND t.tag_id IN ({placeholders})) = {}",
                tag_ids.len()
            ));
            for id in tag_ids {
                binds.push(SqlValue::Text(id.clone()));
            }
        }

        if !clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&clauses.join(" AND "));
        }

        if counting {
            return Ok((sql, binds));
        }
        if ranked {
            // Deliberately *not* `n.pinned DESC` first. Pinning says "keep this
            // where I can see it", not "this answers the question" — floating a
            // barely-matching pinned note above the note that actually answers
            // is how a retrieved context ends up full of the wrong material.
            sql.push_str(if has_text {
                " ORDER BY score DESC"
            } else {
                " ORDER BY n.updated_at DESC"
            });
        } else {
            // Pinned notes float, then the requested order. Relevance only means
            // anything when there is an FTS match to rank.
            let order_by = match query.sort.as_deref().unwrap_or("updated") {
                "created" => "n.created_at DESC",
                "title" => "n.title COLLATE NOCASE ASC",
                "manual" => "n.\"order\" ASC, n.updated_at DESC",
                "relevance" if pages && has_text => "hit.relevance",
                "relevance" if has_text => "notes_fts.rank",
                _ => "n.updated_at DESC",
            };
            sql.push_str(&format!(" ORDER BY n.pinned DESC, {order_by}, n.id"));
        }

        sql.push_str(" LIMIT ? OFFSET ?");
        binds.push(SqlValue::Integer(query.limit.unwrap_or(200)));
        binds.push(SqlValue::Integer(query.offset.unwrap_or(0)));

        Ok((sql, binds))
    }
}

/// Keep every facet and exclusion, then remove all lexical hits before
/// scoring. In particular, a PDF and its owning note occupy a single slot.
pub(super) fn semantic_candidates(query: &NoteQuery) -> DbResult<(String, Vec<SqlValue>)> {
    let mut scoped = query.clone();
    scoped.text = None;
    if let Some(expr) = &mut scoped.text_expression {
        expr.groups.clear();
    }
    let (scope, mut binds) = build_note_query(&scoped, Projection::Ids)?;
    let (lexical, args) = build_note_query(query, Projection::Ids)?;
    binds.extend(args);
    Ok((format!("{scope} EXCEPT {lexical}"), binds))
}

pub(super) fn summaries_by_id(db: &Connection, ids: &[String]) -> DbResult<Vec<NoteSummary>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let slots = vec!["?"; ids.len()].join(",");
    let mut stmt = db.prepare(&format!(
        "SELECT n.id, n.course_id, n.section_id, n.title, n.pinned, n.archived,
                n.trashed_at, n.created_at, n.updated_at, n.[order],
                NULL AS pdf_id, '' AS snippet_text FROM notes n WHERE n.id IN ({slots})"
    ))?;
    let rows = stmt
        .query_map(params_from_iter(ids), row_to_summary)?
        .collect::<rusqlite::Result<_>>()?;
    attach_tags(db, rows)
}

/// One extra query for every note's tags, rather than N. At list sizes of a few
/// hundred this is the difference between one round trip and hundreds.
fn attach_tags(connection: &Connection, mut rows: Vec<NoteSummary>) -> DbResult<Vec<NoteSummary>> {
    if rows.is_empty() {
        return Ok(rows);
    }

    let placeholders = vec!["?"; rows.len()].join(", ");
    let mut statement = connection.prepare(&format!(
        "SELECT note_id, tag_id FROM note_tags WHERE note_id IN ({placeholders})"
    ))?;
    let ids: Vec<SqlValue> = rows
        .iter()
        .map(|row| SqlValue::Text(row.id.clone()))
        .collect();

    let pairs = statement
        .query_map(params_from_iter(ids.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    for (note_id, tag_id) in pairs {
        if let Some(row) = rows.iter_mut().find(|row| row.id == note_id) {
            row.tag_ids.push(tag_id);
        }
    }
    Ok(rows)
}

enum NoteTextFilter {
    Match(String),
    Exclude(String),
}

fn note_text_filter(query: &NoteQuery) -> Option<NoteTextFilter> {
    if let Some(expression) = &query.text_expression {
        let includes = expression
            .groups
            .iter()
            .filter(|group| !group.is_empty())
            .map(|group| {
                // Implicit AND keeps punctuation-only terms harmless next to
                // real words, just as in a plain-text search.
                let terms = group.iter().map(fts_search_term).collect::<Vec<_>>();
                format!("({})", terms.join(" "))
            })
            .collect::<Vec<_>>()
            .join(" OR ");
        let excludes = expression
            .exclude
            .iter()
            .map(fts_search_term)
            .collect::<Vec<_>>()
            .join(" OR ");
        return match (includes.is_empty(), excludes.is_empty()) {
            (false, false) => Some(NoteTextFilter::Match(format!(
                "({includes}) NOT ({excludes})"
            ))),
            (false, true) => Some(NoteTextFilter::Match(includes)),
            (true, false) => Some(NoteTextFilter::Exclude(excludes)),
            (true, true) => None,
        };
    }

    let text = query.text.as_deref()?.trim();
    if text.is_empty() {
        return None;
    }
    let mode = match query.text_match.as_deref() {
        Some("any") => TextMatch::Any,
        _ => TextMatch::All,
    };
    Some(NoteTextFilter::Match(fts_match_expression(text, mode)))
}

fn fts_search_term(term: &NoteSearchTerm) -> String {
    fts_quote(&term.text, term.phrase)
}

fn fts_quote(text: &str, phrase: bool) -> String {
    // FTS5 parses MATCH as a C string. Replace embedded NULs before quoting so
    // that every closing quote still reaches the parser.
    let escaped = text.replace('\0', " ").replace('"', "\"\"");
    let suffix = if phrase { "" } else { "*" };
    format!("\"{escaped}\"{suffix}")
}

/// Turn literal words into an FTS5 prefix query for retrieval and tasks.
pub(crate) fn fts_match_expression(text: &str, mode: TextMatch) -> String {
    let terms = text
        .split_whitespace()
        .map(|token| fts_quote(token, false))
        .collect::<Vec<_>>();
    match mode {
        TextMatch::All => terms.join(" "),
        TextMatch::Any => terms.join(" OR "),
    }
}

pub fn get(store: &Store, note_id: &str) -> DbResult<Option<Note>> {
    store.with(|connection| get_in(connection, note_id))
}

pub struct NoteDetails {
    pub note: Note,
    pub course: Option<Course>,
    pub tags: Vec<Tag>,
}

/// Keep the revision, filing and tag metadata in one read snapshot. Release
/// the connection before rendering Markdown or serializing the response.
pub fn get_details(store: &Store, note_id: &str) -> DbResult<Option<NoteDetails>> {
    store.with(|connection| {
        let tx = connection.unchecked_transaction()?;
        let Some(note) = get_in(&tx, note_id)? else {
            return Ok(None);
        };
        let course = match note.course_id.as_deref() {
            Some(id) => super::organization::course_in(&tx, id)?,
            None => None,
        };
        let tags = super::organization::note_tags_in(&tx, note_id)?;
        tx.commit()?;
        Ok(Some(NoteDetails { note, course, tags }))
    })
}

pub(crate) fn get_in(connection: &Connection, note_id: &str) -> DbResult<Option<Note>> {
    let mut statement = connection.prepare(
        "SELECT id, course_id, section_id, title, doc_json, plain_text, pinned, archived, \
             trashed_at, created_at, updated_at, \"order\", import_key, imported_at, \
             lecture_key FROM notes WHERE id = ?",
    )?;

    let mut rows = statement.query([note_id])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };

    let doc_json: String = row.get("doc_json")?;
    let mut note = Note {
        id: row.get("id")?,
        course_id: row.get("course_id")?,
        section_id: row.get("section_id")?,
        title: row.get("title")?,
        doc: serde_json::from_str(&doc_json)?,
        plain_text: row.get("plain_text")?,
        tag_ids: Vec::new(),
        pinned: row.get::<_, i64>("pinned")? != 0,
        archived: row.get::<_, i64>("archived")? != 0,
        trashed_at: row.get("trashed_at")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        order: row.get("order")?,
        import_key: row.get("import_key")?,
        imported_at: row.get("imported_at")?,
        lecture_key: row.get("lecture_key")?,
    };

    let mut tag_statement = connection.prepare("SELECT tag_id FROM note_tags WHERE note_id = ?")?;
    note.tag_ids = tag_statement
        .query_map([note_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(Some(note))
}

pub(crate) fn list_all_in(connection: &Connection) -> DbResult<Vec<Note>> {
    let mut statement = connection.prepare(
        "SELECT id, course_id, section_id, title, doc_json, plain_text, pinned, archived,
         trashed_at, created_at, updated_at, \"order\", import_key, imported_at,
         lecture_key FROM notes ORDER BY rowid",
    )?;
    let mut notes = statement
        .query_map([], |row| {
            let doc_json: String = row.get(4)?;
            Ok(Note {
                id: row.get(0)?,
                course_id: row.get(1)?,
                section_id: row.get(2)?,
                title: row.get(3)?,
                doc: serde_json::from_str(&doc_json).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        4,
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })?,
                plain_text: row.get(5)?,
                tag_ids: Vec::new(),
                pinned: row.get::<_, i64>(6)? != 0,
                archived: row.get::<_, i64>(7)? != 0,
                trashed_at: row.get(8)?,
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
                order: row.get(11)?,
                import_key: row.get(12)?,
                imported_at: row.get(13)?,
                lecture_key: row.get(14)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let positions: std::collections::HashMap<String, usize> = notes
        .iter()
        .enumerate()
        .map(|(index, note)| (note.id.clone(), index))
        .collect();
    let mut tags = connection.prepare("SELECT note_id, tag_id FROM note_tags")?;
    let pairs = tags
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (note_id, tag_id) in pairs {
        if let Some(index) = positions.get(&note_id) {
            notes[*index].tag_ids.push(tag_id);
        }
    }
    Ok(notes)
}

/// Every note whose `import_key` starts with `prefix` -- one source's worth,
/// e.g. `obsidian:`. Trashed notes are included so the planner can decide what
/// a trashed import means rather than this query deciding for it.
///
/// A prefix comparison by `substr` rather than `LIKE`: a vault path may hold
/// `%` or `_`, and escaping them is one more thing to get wrong.
pub fn list_imported(store: &Store, prefix: &str) -> DbResult<Vec<ImportedNote>> {
    store.with(|connection| {
        let mut statement = connection.prepare(
            "SELECT id, import_key, title, plain_text, updated_at, imported_at, trashed_at
             FROM notes
             WHERE import_key IS NOT NULL AND substr(import_key, 1, length(?1)) = ?1
             ORDER BY imported_at DESC, rowid DESC",
        )?;
        let rows = statement
            .query_map([prefix], |row| {
                Ok(ImportedNote {
                    id: row.get(0)?,
                    import_key: row.get(1)?,
                    title: row.get(2)?,
                    plain_text: row.get(3)?,
                    updated_at: row.get(4)?,
                    imported_at: row.get(5)?,
                    trashed_at: row.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })
}

/// Every note's title, trashed ones included -- `resolve_wiki_title_in` does
/// not skip Trash, so a title in Trash still captures a bare `[[Title]]`.
pub fn list_titles(store: &Store) -> DbResult<Vec<NoteTitle>> {
    store.with(|connection| {
        let mut statement = connection.prepare("SELECT id, title FROM notes ORDER BY rowid")?;
        let rows = statement
            .query_map([], |row| {
                Ok(NoteTitle {
                    id: row.get(0)?,
                    title: row.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })
}

pub fn upsert(store: &Store, note: &Note) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Notes, |transaction| {
        upsert_in(transaction, note)
    })
}

/// Write a batch of notes in one transaction.
///
/// The point is not only speed. `upsert_in` back-fills the `[[Title]]` links
/// that were waiting for each note as it lands, so a batch whose notes refer to
/// one another resolves in both directions **whatever order they arrive in** --
/// a note linking forwards to one not yet written gets a null target, and the
/// back-fill repairs it when that note appears. No sorting the batch by
/// dependency. A link that carries an id the importer minted is resolved once
/// the batch is in, because its title need not be the note's.
///
/// One transaction also means one failure mode: a bad note rolls the whole
/// batch back rather than leaving a half-imported library behind.
pub fn upsert_many(store: &Store, notes: &[Note]) -> DbResult<()> {
    store.write(crate::db::LibraryChange::Notes, |transaction| {
        for note in notes {
            upsert_in(transaction, note)?;
        }
        resolve_id_links_in(transaction, notes)
    })
}

/// Atomically replace a note only if the durable row is still the version the
/// caller read. Imports and recovery continue to use unconditional `upsert`.
pub fn upsert_if_unchanged(store: &Store, note: &Note, base_updated_at: &str) -> DbResult<bool> {
    store.write(crate::db::LibraryChange::Notes, |transaction| {
        replace_in(transaction, note, base_updated_at)
    })
}

/// The snapshot selects the actual pre-image inside the same transaction.
/// A rejected edit must leave neither a history row nor a change event.
pub fn edit(
    store: &Store,
    edit: notabene_core::note::NoteEdit,
    snapshot_id: &str,
    now: &str,
) -> DbResult<Option<Note>> {
    store.tracked(crate::db::LibraryChange::Notes, |tx, history| {
        let Some(current) = get_in(tx, &edit.note_id)? else {
            return Ok(None);
        };
        let base = current.updated_at.clone();
        let plan = edit.plan(current.clone(), now).map_err(DbError::Other)?;
        if let Some(plan) = &plan {
            history.record_by(&current, &plan.note, plan.run_id.as_deref(), plan.agent);
        }
        commit_edit(tx, plan, snapshot_id, &base)
    })
}

/// Read, validate and persist against one SQLite revision. The document
/// and derived indexes stay in the store, only the receipt crosses IPC.
pub fn save_steps(
    store: &Store,
    change: notabene_core::note::steps::EditorChange,
    cause: Option<String>,
    snapshot_id: &str,
    now: &str,
) -> DbResult<Option<notabene_core::note::steps::EditorReceipt>> {
    let domain = crate::db::LibraryChange::NoteEdited(change.note_id.clone());
    store.tracked(domain, |tx, history| {
        let Some(current) = get_in(tx, &change.note_id)? else {
            return Ok(None);
        };
        let base = current.updated_at.clone();
        let Some((plan, receipt)) = change
            .save(history, current, cause, now)
            .map_err(DbError::Other)?
        else {
            return Ok(None);
        };
        commit_edit(tx, Some(plan), snapshot_id, &base)?;
        Ok(Some(receipt))
    })
}

pub fn move_history(
    store: &Store,
    requests: Vec<notabene_core::note::undo::UndoRequest>,
    now: &str,
    mut snapshot_id: impl FnMut() -> String,
) -> DbResult<Vec<notabene_core::note::undo::UndoOutcome>> {
    use notabene_core::note::undo::UndoOutcome;
    store.tracked(crate::db::LibraryChange::Notes, |tx, history| {
        let notes = requests
            .iter()
            .map(|r| get_in(tx, &r.note_id))
            .collect::<DbResult<Vec<_>>>()?;
        let bases: Vec<_> = requests.iter().map(|r| r.base_updated_at.clone()).collect();
        let results = history
            .travel_batch(requests, notes, now)
            .map_err(DbError::Other)?;
        let mut changed = Vec::new();
        for (result, base) in results.iter().zip(bases) {
            if let UndoOutcome::Applied { note, .. } = result {
                snapshot_in(
                    tx,
                    &snapshot_id(),
                    &note.id,
                    "restore",
                    None,
                    &note.updated_at,
                )?;
                if !replace_in(tx, note, &base)? {
                    return Err(DbError::Other("note changed during undo".into()));
                }
                changed.push(note.clone());
            }
        }
        if !changed.is_empty() {
            resolve_id_links_in(tx, &changed)?;
        }
        Ok(results)
    })
}

pub(super) fn commit_edit(
    tx: &Connection,
    plan: Option<notabene_core::note::EditPlan>,
    snapshot_id: &str,
    base: &str,
) -> DbResult<Option<Note>> {
    let Some(plan) = plan else { return Ok(None) };
    if let Some(cause) = plan.cause {
        snapshot_in(
            tx,
            snapshot_id,
            &plan.note.id,
            &cause,
            plan.run_id.as_deref(),
            &plan.note.updated_at,
        )?;
    }
    #[cfg(test)]
    tests::stop_writer("snapshot");
    if !replace_in(tx, &plan.note, base)? {
        return Err(DbError::Other(
            "note changed inside edit transaction".into(),
        ));
    }
    Ok(Some(plan.note))
}

fn snapshot_in(
    tx: &Connection,
    id: &str,
    note_id: &str,
    cause: &str,
    run_id: Option<&str>,
    at: &str,
) -> DbResult<()> {
    let count = tx.execute(
        "INSERT INTO snapshots (id, note_id, doc_json, title, cause, run_id, created_at)
         SELECT ?1, id, doc_json, title, ?2, ?3, ?4 FROM notes WHERE id = ?5",
        rusqlite::params![id, cause, run_id, at, note_id],
    )?;
    if count != 1 {
        return Err(DbError::Other("snapshot source disappeared".into()));
    }
    Ok(())
}

/// A merge and its source dispositions, or one chunk of re-import updates.
/// Return only the created note or the open editor's row across IPC.
pub fn apply_batch(
    store: &Store,
    command: NoteBatch,
    run_id: Option<&str>,
    editor_id: Option<&str>,
    now: &str,
    mut snapshot_id: impl FnMut() -> String,
) -> DbResult<Result<Option<Note>, NoteBatchError>> {
    store.tracked(crate::db::LibraryChange::Notes, |tx, history| {
        let rows = command
            .ids()
            .into_iter()
            .map(|id| get_in(tx, id))
            .collect::<DbResult<Vec<_>>>()?;
        let bases: Vec<_> = rows
            .iter()
            .flatten()
            .map(|n| n.updated_at.clone())
            .collect();
        let agent = matches!(&command, NoteBatch::Merge { agent: true, .. });
        let plan = match command.plan(rows, now) {
            Ok(plan) => plan,
            Err(error) => return Ok(Err(error)),
        };
        if let Some(created) = &plan.created {
            insert_new_in(tx, std::slice::from_ref(created))?;
        }
        for source in &plan.sources {
            if let Some(before) = get_in(tx, &source.id)? {
                let mut after = before.clone();
                after.archived = source.archived;
                after.updated_at = source.updated_at.clone();
                history.record_by(&before, &after, run_id, agent);
            }
            if let Some(cause) = plan.cause {
                snapshot_in(
                    tx,
                    &snapshot_id(),
                    &source.id,
                    cause,
                    run_id,
                    &source.updated_at,
                )?;
            }
            // Source documents and recovery journals stay untouched.
            tx.execute(
                "UPDATE notes SET archived = ?1, trashed_at = ?2, updated_at = ?3 WHERE id = ?4",
                rusqlite::params![
                    source.archived,
                    source.trashed_at,
                    source.updated_at,
                    source.id
                ],
            )?;
        }
        for (note, base) in plan.updates.iter().zip(bases) {
            if let Some(before) = get_in(tx, &note.id)? {
                history.record(&before, note, run_id);
            }
            snapshot_in(
                tx,
                &snapshot_id(),
                &note.id,
                "import",
                run_id,
                &note.updated_at,
            )?;
            if !replace_in(tx, note, &base)? {
                return Err(DbError::Other(
                    "note changed inside re-import transaction".into(),
                ));
            }
        }
        if !plan.updates.is_empty() {
            resolve_id_links_in(tx, &plan.updates)?;
        }
        Ok(Ok(plan.created.or_else(|| {
            plan.updates
                .into_iter()
                .find(|n| Some(n.id.as_str()) == editor_id)
        })))
    })
}

/// The receipt describes a committed review. Nothing leaves the transaction
/// if a later document, task, or manual link fails.
pub fn review(
    store: &Store,
    command: notabene_core::review::ReviewCommand,
    now: &str,
    mut snapshot_id: impl FnMut() -> String,
) -> DbResult<Result<notabene_core::review::ReviewPlan, notabene_core::review::ReviewError>> {
    use super::tasks;
    use notabene_core::review::ReviewCommand;
    let undo = matches!(command, ReviewCommand::Undo { .. });
    store.tracked(crate::db::LibraryChange::Review, |tx, history| {
        let mut notes = Vec::new();
        let mut bases = std::collections::HashMap::new();
        for id in command.note_ids() {
            if let Some(note) = get_in(tx, id)? {
                bases.insert(note.id.clone(), note.updated_at.clone());
                notes.push(note);
            }
        }
        let mut tasks = Vec::new();
        for id in command.task_ids() {
            if let Some(task) = tasks::get_in(tx, id)? {
                // A student who added subtasks has adopted this task, even
                // though attaching a child does not bump the parent's revision.
                if undo
                    && tx
                        .prepare_cached(
                            "SELECT 1 FROM tasks WHERE parent_id = ? AND trashed_at IS NULL",
                        )?
                        .exists([id])?
                {
                    continue;
                }
                tasks.push(task);
            }
        }
        let plan = match command.plan(notes, tasks, now) {
            Ok(plan) => plan,
            Err(error) => return Ok(Err(error)),
        };
        for note in &plan.notes {
            if let Some(before) = get_in(tx, &note.id)? {
                history.record(&before, note, None);
            }
            snapshot_in(
                tx,
                &snapshot_id(),
                &note.id,
                if undo { "restore" } else { "ai" },
                None,
                &note.updated_at,
            )?;
            if !replace_in(tx, note, &bases[&note.id])? {
                return Err(DbError::Other(
                    "note changed inside review transaction".into(),
                ));
            }
        }
        if !plan.notes.is_empty() {
            resolve_id_links_in(tx, &plan.notes)?;
        }
        if let Some(lecture) = &plan.link_to {
            for task in &plan.create {
                tasks::upsert_in(tx, task)?;
                tasks::set_manual_note_links_in(tx, &task.id, std::slice::from_ref(lecture))?;
            }
        }
        tasks::trash_in(tx, &plan.trash, now)?;
        Ok(Ok(plan))
    })
}

fn replace_in(transaction: &Connection, note: &Note, base_updated_at: &str) -> DbResult<bool> {
    // Editing formatting or a note's other non-searchable metadata need
    // not tokenize the whole note again. Recheck the tags after a match.
    let Some(search_text_matches) = transaction
        .query_row(
            "SELECT title = ?3 COLLATE BINARY AND plain_text = ?4 AND course_id IS ?5
             FROM notes WHERE id = ?1 AND updated_at = ?2",
            rusqlite::params![
                note.id,
                base_updated_at,
                note.title,
                note.plain_text,
                note.course_id
            ],
            |row| row.get::<_, bool>(0),
        )
        .optional()?
    else {
        return Ok(false);
    };
    let search_unchanged = search_text_matches && same_note_tags(transaction, note)?;
    let doc_json = serde_json::to_string(&note.doc)?;
    let (has_image, has_drawing, has_table) = doc_features(&note.doc);
    let changed = transaction.execute(
        "UPDATE notes SET course_id = ?1, section_id = ?2, title = ?3,
             doc_json = ?4, plain_text = ?5, pinned = ?6, archived = ?7,
             trashed_at = ?8, updated_at = ?9, \"order\" = ?10,
             has_image = ?11, has_drawing = ?12, has_table = ?13,
             import_key = ?16, imported_at = ?17, lecture_key = ?18
             WHERE id = ?14 AND updated_at = ?15",
        rusqlite::params![
            note.course_id,
            note.section_id,
            note.title,
            doc_json,
            note.plain_text,
            i64::from(note.pinned),
            i64::from(note.archived),
            note.trashed_at,
            note.updated_at,
            note.order,
            i64::from(has_image),
            i64::from(has_drawing),
            i64::from(has_table),
            note.id,
            base_updated_at,
            note.import_key,
            note.imported_at,
            note.lecture_key,
        ],
    )?;
    if changed == 0 {
        return Ok(false);
    }

    #[cfg(test)]
    tests::stop_writer("document");
    transaction.execute("DELETE FROM note_tags WHERE note_id = ?", [&note.id])?;
    for tag_id in &note.tag_ids {
        transaction.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?1, ?2)",
            rusqlite::params![note.id, tag_id],
        )?;
    }
    rebuild_links(transaction, &note.id, &note.doc)?;
    transaction.execute(
        "UPDATE note_links SET target_id = ?1
             WHERE target_id IS NULL AND target_title = ?2 COLLATE NOCASE",
        rusqlite::params![note.id, note.title],
    )?;
    if !search_unchanged {
        reindex_note(transaction, &note.id)?;
    }
    super::tasks::rebuild_mentions_in(transaction, &note.id, &note.doc)?;
    #[cfg(test)]
    tests::stop_writer("indexes");
    transaction.execute("DELETE FROM editor_journal WHERE note_id = ?", [&note.id])?;
    #[cfg(test)]
    tests::stop_writer("retired");
    Ok(true)
}

fn same_note_tags(connection: &Connection, note: &Note) -> DbResult<bool> {
    let mut statement = connection
        .prepare_cached("SELECT tag_id FROM note_tags WHERE note_id = ? ORDER BY tag_id")?;
    let existing = statement
        .query_map([&note.id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut incoming: Vec<&str> = note.tag_ids.iter().map(String::as_str).collect();
    incoming.sort_unstable();
    incoming.dedup();
    Ok(existing.iter().map(String::as_str).eq(incoming))
}

pub(crate) fn upsert_in(transaction: &Connection, note: &Note) -> DbResult<()> {
    let doc_json = serde_json::to_string(&note.doc)?;
    let (has_image, has_drawing, has_table) = doc_features(&note.doc);

    transaction.execute(
        "INSERT INTO notes (id, course_id, section_id, title, doc_json, plain_text, \
         pinned, archived, trashed_at, created_at, updated_at, \"order\", \
         has_image, has_drawing, has_table, import_key, imported_at, lecture_key) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, \
         ?18) \
         ON CONFLICT(id) DO UPDATE SET \
         course_id = excluded.course_id, section_id = excluded.section_id, \
         title = excluded.title, doc_json = excluded.doc_json, \
         plain_text = excluded.plain_text, pinned = excluded.pinned, \
         archived = excluded.archived, trashed_at = excluded.trashed_at, \
         updated_at = excluded.updated_at, \"order\" = excluded.\"order\", \
         has_image = excluded.has_image, has_drawing = excluded.has_drawing, \
         has_table = excluded.has_table, import_key = excluded.import_key, \
         imported_at = excluded.imported_at, lecture_key = excluded.lecture_key",
        rusqlite::params![
            note.id,
            note.course_id,
            note.section_id,
            note.title,
            doc_json,
            note.plain_text,
            i64::from(note.pinned),
            i64::from(note.archived),
            note.trashed_at,
            note.created_at,
            note.updated_at,
            note.order,
            i64::from(has_image),
            i64::from(has_drawing),
            i64::from(has_table),
            note.import_key,
            note.imported_at,
            note.lecture_key,
        ],
    )?;

    // Replace rather than diff: the set is tiny and this cannot drift.
    transaction.execute("DELETE FROM note_tags WHERE note_id = ?", [&note.id])?;
    for tag_id in &note.tag_ids {
        transaction.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?1, ?2)",
            rusqlite::params![note.id, tag_id],
        )?;
    }

    rebuild_links(transaction, &note.id, &note.doc)?;
    // A newly-created note resolves any older `[[Title]]` links that were
    // waiting for it. Existing id-backed links are deliberately untouched.
    transaction.execute(
        "UPDATE note_links SET target_id = ?1
         WHERE target_id IS NULL AND target_title = ?2 COLLATE NOCASE",
        rusqlite::params![note.id, note.title],
    )?;
    reindex_note(transaction, &note.id)?;
    // Inline task chips are derived from the document the same way wiki links
    // are: the prose is the source of truth, so they are rebuilt on every save.
    super::tasks::rebuild_mentions_in(transaction, &note.id, &note.doc)?;

    // The note reached disk, so any journalled in-flight copy is stale.
    transaction.execute("DELETE FROM editor_journal WHERE note_id = ?", [&note.id])?;
    Ok(())
}

/// Keep all FTS fields derived from surrounding entities in one row. Course,
/// tag, and attachment writes call this too, so changing metadata is searchable
/// immediately without a full rebuild.
pub(crate) fn reindex_note(connection: &Connection, note_id: &str) -> DbResult<()> {
    let row = connection.query_row(
        "SELECT n.rowid, n.title, n.plain_text,
                COALESCE((
                    SELECT group_concat(
                        CASE WHEN t.namespace IS NULL THEN t.name
                             ELSE t.namespace || ':' || t.name END,
                        ' '
                    )
                    FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                    WHERE nt.note_id = n.id
                ), ''),
                COALESCE((SELECT c.name FROM courses c WHERE c.id = n.course_id), ''),
                COALESCE((
                    SELECT group_concat(a.name, ' ')
                    FROM attachments a WHERE a.note_id = n.id
                ), '')
         FROM notes n WHERE n.id = ?",
        [note_id],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        },
    )?;

    connection.execute("DELETE FROM notes_fts WHERE rowid = ?", [row.0])?;
    connection.execute(
        "INSERT INTO notes_fts(rowid, title, plain_text, tags, course, attachments)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![row.0, row.1, row.2, row.3, row.4, row.5],
    )?;
    Ok(())
}

#[derive(Debug)]
struct WikiTarget {
    note_id: Option<String>,
    title: String,
}

fn wiki_targets(doc: &serde_json::Value) -> Vec<WikiTarget> {
    fn walk(node: &serde_json::Value, targets: &mut Vec<WikiTarget>) {
        if node.get("type").and_then(|value| value.as_str()) == Some("wikiLink") {
            if let Some(attrs) = node.get("attrs") {
                let title = attrs
                    .get("title")
                    .and_then(|value| value.as_str())
                    .unwrap_or_default()
                    .trim();
                if !title.is_empty() {
                    targets.push(WikiTarget {
                        note_id: attrs
                            .get("noteId")
                            .and_then(|value| value.as_str())
                            .map(str::to_owned),
                        title: title.to_owned(),
                    });
                }
            }
        }
        if let Some(children) = node.get("content").and_then(|value| value.as_array()) {
            for child in children {
                walk(child, targets);
            }
        }
    }

    let mut targets = Vec::new();
    walk(doc, &mut targets);
    targets
}

/// The note a bare `[[Title]]` points at, or nothing.
///
/// One function rather than one query written twice, because two callers need
/// the same answer for different reasons: the backlink index resolves titles
/// when a note is saved, and the editor resolves one when a link is clicked.
/// If those ever disagreed, a link would navigate somewhere the inspector does
/// not list as a backlink -- so they share this by construction.
///
/// `LIMIT 1` on a case-insensitive match means duplicate titles resolve to
/// whichever row SQLite reaches first. That is a real limitation rather than
/// an oversight (see plan §8): the importers detect duplicates within a batch
/// and disambiguate before writing, because guessing here would be worse.
///
/// Trashed notes are deliberately not excluded. Trash is recoverable, the
/// backlink index keeps its row either way, and filtering here alone would
/// reintroduce exactly the disagreement this function exists to prevent.
pub(crate) fn resolve_wiki_title_in(
    connection: &Connection,
    title: &str,
) -> DbResult<Option<String>> {
    Ok(connection
        .query_row(
            "SELECT id FROM notes WHERE title = ? COLLATE NOCASE LIMIT 1",
            [title],
            |row| row.get::<_, String>(0),
        )
        .optional()?)
}

pub fn resolve_wiki_title(store: &Store, title: &str) -> DbResult<Option<String>> {
    let title = title.trim().to_owned();
    if title.is_empty() {
        return Ok(None);
    }
    store.with(|connection| resolve_wiki_title_in(connection, &title))
}

/// The live note `lecture.start` opened for one meeting on one day (plan §4
/// item 2), by `lecture_key`. Trashed notes are not today's lecture; when more
/// than one note somehow holds the key, the most recently edited wins.
pub fn find_lecture_note(store: &Store, lecture_key: &str) -> DbResult<Option<String>> {
    store.with(|connection| {
        Ok(connection
            .query_row(
                "SELECT id FROM notes WHERE lecture_key = ?1 AND trashed_at IS NULL
                 ORDER BY updated_at DESC LIMIT 1",
                [lecture_key],
                |row| row.get(0),
            )
            .optional()?)
    })
}

fn rebuild_links(connection: &Connection, note_id: &str, doc: &serde_json::Value) -> DbResult<()> {
    connection.execute("DELETE FROM note_links WHERE source_id = ?", [note_id])?;
    for target in wiki_targets(doc) {
        let target_id = match target.note_id {
            Some(id) => Some(id),
            None => resolve_wiki_title_in(connection, &target.title)?,
        };
        connection.execute(
            // A link can name a note that is not there: purged, or later in
            // the same import. It waits unresolved, as a bare `[[Title]]` does
            // -- inserting the id would break the foreign key and, with it,
            // the whole save or restore.
            "INSERT OR REPLACE INTO note_links (source_id, target_id, target_title)
             VALUES (?1, (SELECT id FROM notes WHERE id = ?2), ?3)",
            rusqlite::params![note_id, target_id, target.title],
        )?;
    }
    Ok(())
}

/// Point the links that carry an id at their notes, once a batch has arrived.
///
/// `upsert_in` resolves waiting links by title, but a link with an id may show
/// an older title than its note has now, or one another note shares: only the
/// document can say. Linear in what it is given, with no title lookups -- an
/// import calls this for every chunk of a vault that may hold thousands of
/// dangling links.
pub(crate) fn resolve_id_links_in(connection: &Connection, notes: &[Note]) -> DbResult<()> {
    let mut point = connection.prepare(
        "UPDATE note_links SET target_id = ?2
         WHERE source_id = ?1 AND target_title = ?3 AND target_id IS NOT ?2
           AND EXISTS (SELECT 1 FROM notes WHERE id = ?2)",
    )?;
    for note in notes {
        for target in wiki_targets(&note.doc) {
            if let Some(id) = target.note_id {
                point.execute(rusqlite::params![note.id, id, target.title])?;
            }
        }
    }

    // Notes written before this batch that were waiting for one of its ids.
    // A bare `[[Title]]` has no id, so its document is not even parsed.
    let arrived: std::collections::HashSet<&str> =
        notes.iter().map(|note| note.id.as_str()).collect();
    let waiting = connection
        .prepare(
            "SELECT id, doc_json FROM notes
             WHERE id IN (SELECT source_id FROM note_links WHERE target_id IS NULL)
               AND instr(doc_json, '\"noteId\":\"') > 0",
        )?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (source, doc) in waiting {
        for target in wiki_targets(&serde_json::from_str(&doc)?) {
            if let Some(id) = target.note_id.filter(|id| arrived.contains(id.as_str())) {
                point.execute(rusqlite::params![source, id, target.title])?;
            }
        }
    }
    Ok(())
}

pub fn list_backlinks(store: &Store, note_id: &str) -> DbResult<Vec<Backlink>> {
    store.with(|connection| list_backlinks_in(connection, note_id))
}

pub(crate) fn list_backlinks_in(connection: &Connection, note_id: &str) -> DbResult<Vec<Backlink>> {
    let mut statement = connection.prepare(
        "SELECT n.id, n.title, substr(n.plain_text, 1, 200), n.updated_at
         FROM note_links l JOIN notes n ON n.id = l.source_id
         WHERE l.target_id = ? AND n.trashed_at IS NULL
         ORDER BY n.updated_at DESC",
    )?;
    let rows = statement
        .query_map([note_id], |row| {
            Ok(Backlink {
                source_id: row.get(0)?,
                source_title: row.get(1)?,
                snippet: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Walk the document once for the denormalised `has_*` flags.
fn doc_features(doc: &serde_json::Value) -> (bool, bool, bool) {
    fn walk(node: &serde_json::Value, flags: &mut (bool, bool, bool)) {
        if let Some(kind) = node.get("type").and_then(|value| value.as_str()) {
            match kind {
                "image" => flags.0 = true,
                "drawing" | "excalidraw" => flags.1 = true,
                "table" => flags.2 = true,
                _ => {}
            }
        }
        if let Some(children) = node.get("content").and_then(|value| value.as_array()) {
            for child in children {
                walk(child, flags);
            }
        }
    }

    let mut flags = (false, false, false);
    walk(doc, &mut flags);
    flags
}

/// Creation must never overwrite a durable note, even when an importer
/// preassigned an id. A collision rolls back the entire chunk.
pub fn create(store: &Store, inputs: Vec<NewNote>, now: &str) -> DbResult<Vec<Note>> {
    let notes = inputs
        .into_iter()
        .map(|input| input.build(now).map_err(DbError::Other))
        .collect::<DbResult<Vec<_>>>()?;
    store.write(crate::db::LibraryChange::Notes, |tx| {
        insert_new_in(tx, &notes)?;
        Ok(notes)
    })
}

fn insert_new_in(tx: &Connection, notes: &[Note]) -> DbResult<()> {
    let mut exists = tx.prepare_cached("SELECT 1 FROM notes WHERE id = ?")?;
    for note in notes {
        if exists.exists([&note.id])? {
            return Err(DbError::Other("duplicate note id".into()));
        }
        upsert_in(tx, note)?;
    }
    resolve_id_links_in(tx, notes)
}

/// Read only the metadata needed to check the whole selection. Neither
/// operation may rewrite a document or discard an in-flight recovery row.
pub fn apply_selection(
    store: &Store,
    command: &NoteSelection,
    now: &str,
) -> DbResult<SelectionPlan> {
    store.write(crate::db::LibraryChange::Notes, |tx| {
        let mut read =
            tx.prepare_cached("SELECT updated_at, trashed_at, \"order\" FROM notes WHERE id = ?")?;
        let mut rows = Vec::with_capacity(command.ids().len());
        for id in command.ids() {
            if let Some(position) = read
                .query_row([id], |row| {
                    Ok(NotePosition {
                        id: id.clone(),
                        updated_at: row.get(0)?,
                        trashed_at: row.get(1)?,
                        order: row.get(2)?,
                    })
                })
                .optional()?
            {
                rows.push(position);
            }
        }
        let plan = command.plan(rows, now);
        if let SelectionPlan::Apply { changes } = &plan {
            match command {
                NoteSelection::Trash { .. } => {
                    let mut write =
                        tx.prepare_cached("UPDATE notes SET trashed_at = ? WHERE id = ?")?;
                    for row in changes {
                        write.execute(rusqlite::params![row.trashed_at, row.id])?;
                    }
                }
                NoteSelection::Reorder { .. } => {
                    let mut write =
                        tx.prepare_cached("UPDATE notes SET \"order\" = ? WHERE id = ?")?;
                    for row in changes {
                        write.execute(rusqlite::params![row.order, row.id])?;
                    }
                }
            }
        }
        Ok(plan)
    })
}

pub fn purge(store: &Store, note_id: &str) -> DbResult<()> {
    store.tracked(crate::db::LibraryChange::Notes, |transaction, history| {
        history.forget(note_id);
        transaction.execute(
            "DELETE FROM notes_fts WHERE rowid = (SELECT rowid FROM notes WHERE id = ?)",
            [note_id],
        )?;
        transaction.execute("DELETE FROM notes WHERE id = ?", [note_id])?;
        Ok(())
    })
}

pub fn list_snapshots(store: &Store, note_id: &str) -> DbResult<Vec<SnapshotMeta>> {
    store.with(|connection| list_snapshots_in(connection, note_id, -1))
}

/// Newest first. SQLite reads a negative limit as no limit.
fn list_snapshots_in(
    connection: &Connection,
    note_id: &str,
    limit: i64,
) -> DbResult<Vec<SnapshotMeta>> {
    let mut statement = connection.prepare(
        "SELECT id, note_id, title, cause, run_id, created_at FROM snapshots \
         WHERE note_id = ? ORDER BY created_at DESC LIMIT ?",
    )?;
    let rows = statement
        .query_map(rusqlite::params![note_id, limit], |row| {
            Ok(SnapshotMeta {
                id: row.get(0)?,
                note_id: row.get(1)?,
                title: row.get(2)?,
                cause: row.get(3)?,
                run_id: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub struct NoteVersions {
    pub updated_at: String,
    pub versions: Vec<SnapshotMeta>,
    /// Every version the note has, the returned page included.
    pub total: i64,
}

/// The note's revision and its newest versions, from one snapshot: a token
/// read apart from the list could name a save the list does not show.
pub fn versions(store: &Store, note_id: &str, limit: i64) -> DbResult<Option<NoteVersions>> {
    store.with(|connection| {
        let tx = connection.unchecked_transaction()?;
        let updated_at: Option<String> = tx
            .query_row(
                "SELECT updated_at FROM notes WHERE id = ?",
                [note_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(updated_at) = updated_at else {
            return Ok(None);
        };
        let versions = list_snapshots_in(&tx, note_id, limit)?;
        let total = tx.query_row(
            "SELECT count(*) FROM snapshots WHERE note_id = ?",
            [note_id],
            |row| row.get(0),
        )?;
        tx.commit()?;
        Ok(Some(NoteVersions {
            updated_at,
            versions,
            total,
        }))
    })
}

pub fn get_snapshot(store: &Store, snapshot_id: &str) -> DbResult<Option<Snapshot>> {
    store.with(|connection| {
        let mut statement = connection.prepare(
            "SELECT id, note_id, doc_json, title, cause, run_id, created_at FROM snapshots WHERE id = ?",
        )?;
        let mut rows = statement.query([snapshot_id])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let doc_json: String = row.get(2)?;
        Ok(Some(Snapshot {
            id: row.get(0)?,
            note_id: row.get(1)?,
            doc: serde_json::from_str(&doc_json)?,
            title: row.get(3)?,
            cause: row.get(4)?,
            run_id: row.get(5)?,
            created_at: row.get(6)?,
        }))
    })
}

pub(crate) fn list_all_snapshots_in(connection: &Connection) -> DbResult<Vec<Snapshot>> {
    let mut statement = connection.prepare(
        "SELECT id, note_id, doc_json, title, cause, run_id, created_at
         FROM snapshots ORDER BY created_at",
    )?;
    let rows = statement
        .query_map([], |row| {
            let doc_json: String = row.get(2)?;
            Ok(Snapshot {
                id: row.get(0)?,
                note_id: row.get(1)?,
                doc: serde_json::from_str(&doc_json).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        2,
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })?,
                title: row.get(3)?,
                cause: row.get(4)?,
                run_id: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn create_snapshot(
    store: &Store,
    id: &str,
    note_id: &str,
    cause: &str,
    run_id: Option<&str>,
    created_at: &str,
) -> DbResult<Snapshot> {
    store.write(crate::db::LibraryChange::Snapshots, |connection| {
        let note = get_in(connection, note_id)?
            .ok_or_else(|| DbError::Other(format!("cannot snapshot unknown note {note_id}")))?;
        let doc_json = serde_json::to_string(&note.doc)?;

        connection.execute(
            "INSERT INTO snapshots (id, note_id, doc_json, title, cause, run_id, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![id, note_id, doc_json, note.title, cause, run_id, created_at],
        )?;

        Ok(Snapshot {
            id: id.to_string(),
            note_id: note_id.to_string(),
            doc: note.doc,
            title: note.title,
            cause: cause.to_string(),
            run_id: run_id.map(str::to_string),
            created_at: created_at.to_string(),
        })
    })
}

/// Only `library_import` writes a snapshot it did not create — everything else
/// goes through `create_snapshot` — so this exists in the connection-taking
/// form alone.
pub(crate) fn upsert_snapshot_in(connection: &Connection, snapshot: &Snapshot) -> DbResult<()> {
    let doc_json = serde_json::to_string(&snapshot.doc)?;
    connection.execute(
        "INSERT INTO snapshots (id, note_id, doc_json, title, cause, run_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
           note_id = excluded.note_id,
           doc_json = excluded.doc_json,
           title = excluded.title,
           cause = excluded.cause,
           run_id = excluded.run_id,
           created_at = excluded.created_at",
        rusqlite::params![
            snapshot.id,
            snapshot.note_id,
            doc_json,
            snapshot.title,
            snapshot.cause,
            snapshot.run_id,
            snapshot.created_at
        ],
    )?;
    Ok(())
}

pub fn prune_snapshots(
    store: &Store,
    note_id: &str,
    policy: &SnapshotRetentionPolicy,
) -> DbResult<()> {
    if policy.forever {
        return Ok(());
    }

    store.write(crate::db::LibraryChange::Snapshots, |transaction| {
        let mut statement = transaction.prepare(
            "SELECT id, created_at FROM snapshots
             WHERE note_id = ? ORDER BY created_at DESC",
        )?;
        let rows = statement
            .query_map([note_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(statement);

        let now = chrono::Utc::now();
        let mut buckets = std::collections::HashSet::new();
        for (id, created_at) in rows {
            let date = chrono::DateTime::parse_from_rfc3339(&created_at)
                .map_err(|error| DbError::Other(format!("invalid snapshot date: {error}")))?
                .with_timezone(&chrono::Utc);
            let age_days = (now - date).num_seconds().max(0) as f64 / 86_400.0;
            if age_days <= policy.keep_all_days {
                continue;
            }
            let bucket = if age_days <= policy.keep_hourly_days {
                date.format("hour:%Y-%m-%dT%H").to_string()
            } else if age_days <= policy.keep_daily_days {
                date.format("day:%Y-%m-%d").to_string()
            } else {
                date.format("week:%G-%V").to_string()
            };
            if !buckets.insert(bucket) {
                transaction.execute("DELETE FROM snapshots WHERE id = ?", [&id])?;
            }
        }
        Ok(())
    })
}

pub fn purge_trash(store: &Store, trashed_before: &str) -> DbResult<usize> {
    store.tracked(crate::db::LibraryChange::Notes, |transaction, history| {
        let mut removed_ids = transaction
            .prepare("SELECT id FROM notes WHERE trashed_at IS NOT NULL AND trashed_at <= ?")?;
        for id in removed_ids.query_map([trashed_before], |r| r.get::<_, String>(0))? {
            history.forget(&id?);
        }
        // `notes_fts` stopped being an external-content table in v2, so nothing
        // clears it on our behalf. Dropping the index rows first — while the
        // notes still exist to join against — is what `purge` does for a single
        // note, and skipping it here left the index growing forever and skewed
        // the bm25 statistics every search is ranked by.
        transaction.execute(
            "DELETE FROM notes_fts WHERE rowid IN (
                 SELECT rowid FROM notes WHERE trashed_at IS NOT NULL AND trashed_at <= ?
             )",
            [trashed_before],
        )?;
        let removed = transaction.execute(
            "DELETE FROM notes WHERE trashed_at IS NOT NULL AND trashed_at <= ?",
            [trashed_before],
        )?;
        Ok(removed)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{model::Tag, organization};

    /// The same file `src/lib/schema/wireShape.test.ts` parses. One fixture
    /// checked from both ends is the only thing that keeps the Zod schema, the
    /// serde structs, and the SQL columns describing the same note.
    const WIRE_NOTE: &str = include_str!("../../../../src/lib/schema/fixtures/wire-note.json");

    /// A real on-disk database rather than `:memory:` — WAL, the FTS5 triggers,
    /// and the foreign keys are part of what is under test.
    struct TempStore {
        store: Store,
        directory: std::path::PathBuf,
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    fn temp_store() -> TempStore {
        // A timestamp alone is not unique. The clock's real granularity is
        // coarser than a nanosecond, so two tests starting in the same tick --
        // which is routine, since these run in parallel -- got the same
        // directory and quietly shared a database. The counter is what makes
        // the name unique within a process, the process id across the test
        // binaries cargo runs side by side; the timestamp only keeps leftovers
        // distinguishable.
        static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock before the epoch")
            .as_nanos();
        let sequence = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!(
            "notabene-test-{unique}-{}-{sequence}",
            std::process::id()
        ));
        let path = directory.join("notabene.sqlite3");
        let store = Store::open(
            &path,
            std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        )
        .expect("failed to open the test store");
        TempStore { store, directory }
    }

    #[test]
    fn note_survives_ts_to_sqlite_and_back_unchanged() {
        let expected: serde_json::Value =
            serde_json::from_str(WIRE_NOTE).expect("fixture is not valid JSON");
        let note: Note =
            serde_json::from_value(expected.clone()).expect("fixture does not fit the wire struct");

        let temporary = temp_store();
        let store = &temporary.store;

        // Tags exist before a note references them; the join table has a real
        // foreign key and would reject the write otherwise.
        for tag_id in &note.tag_ids {
            organization::upsert_tag(
                store,
                &Tag {
                    id: tag_id.clone(),
                    namespace: None,
                    name: tag_id.clone(),
                    color: "#9b5c2f".into(),
                },
            )
            .expect("failed to seed a tag");
        }

        upsert(store, &note).expect("failed to write the note");
        let read = get(store, &note.id)
            .expect("failed to read the note back")
            .expect("the note vanished between write and read");

        let actual = serde_json::to_value(&read).expect("failed to serialise the note");
        assert_eq!(
            actual, expected,
            "a note changed shape somewhere between TypeScript, IPC, and SQLite"
        );
    }

    #[test]
    fn round_tripping_a_note_leaves_no_journal_row_behind() {
        let expected: serde_json::Value = serde_json::from_str(WIRE_NOTE).unwrap();
        let mut note: Note = serde_json::from_value(expected).unwrap();
        note.tag_ids.clear();

        let temporary = temp_store();
        let store = &temporary.store;
        upsert(store, &note).expect("failed to write the note");

        crate::db::journal::write(
            store,
            &crate::db::journal::JournalEntry {
                note_id: note.id.clone(),
                doc: note.doc.clone(),
                title: note.title.clone(),
                // Newer than the note: this is exactly the state crash
                // recovery exists to notice.
                written_at: "2099-01-01T00:00:00.000Z".into(),
            },
        )
        .expect("failed to journal");

        assert_eq!(
            crate::db::journal::pending(store).unwrap().len(),
            1,
            "a journal row newer than its note should be offered for recovery"
        );

        // Saving the note is what retires the journal row, in the same
        // transaction, so a save can never leave a phantom recovery behind.
        upsert(store, &note).expect("failed to re-write the note");
        assert!(crate::db::journal::pending(store).unwrap().is_empty());
    }

    fn note_with(id: &str, title: &str, text: &str) -> Note {
        Note {
            id: id.into(),
            course_id: None,
            section_id: None,
            title: title.into(),
            doc: serde_json::json!({
                "type": "doc",
                "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": text }] }]
            }),
            plain_text: text.into(),
            tag_ids: Vec::new(),
            pinned: false,
            archived: false,
            trashed_at: None,
            created_at: "2026-07-27T00:00:00.000Z".into(),
            updated_at: "2026-07-27T00:00:00.000Z".into(),
            order: 0,
            import_key: None,
            imported_at: None,
            lecture_key: None,
        }
    }

    /// A note whose body carries one bare `[[title]]` wiki link.
    fn note_linking_to(id: &str, title: &str, target: &str) -> Note {
        let mut note = note_with(id, title, "see also");
        note.doc = serde_json::json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [
                    { "type": "wikiLink", "attrs": { "title": target, "noteId": null } }
                ]
            }]
        });
        note
    }

    fn link_target(store: &Store, source: &str) -> Option<String> {
        store
            .with(|connection| {
                Ok(connection
                    .query_row(
                        "SELECT target_id FROM note_links WHERE source_id = ?",
                        [source],
                        |row| row.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten())
            })
            .unwrap()
    }

    #[test]
    fn a_batch_resolves_its_own_cross_references_in_both_directions() {
        // The whole reason importers can write in any order. `first` links
        // forwards to a note that does not exist yet and `last` links back to
        // one that does; both must end up resolved, with no second pass.
        let temporary = temp_store();
        let store = &temporary.store;

        let batch = vec![
            note_linking_to("first", "First", "Last"),
            note_linking_to("last", "Last", "First"),
        ];
        upsert_many(store, &batch).unwrap();

        assert_eq!(link_target(store, "first").as_deref(), Some("last"));
        assert_eq!(link_target(store, "last").as_deref(), Some("first"));
    }

    #[test]
    fn a_hundred_notes_land_in_one_transaction_with_links_intact() {
        let temporary = temp_store();
        let store = &temporary.store;

        // Every note points at the one after it, so 0..98 all link forwards to
        // a note written later in the same batch.
        let batch: Vec<Note> = (0..100)
            .map(|index| {
                note_linking_to(
                    &format!("n{index}"),
                    &format!("Note {index}"),
                    &format!("Note {}", index + 1),
                )
            })
            .collect();
        upsert_many(store, &batch).unwrap();

        assert_eq!(count(store, &NoteQuery::default()).unwrap(), 100);
        for index in 0..99 {
            assert_eq!(
                link_target(store, &format!("n{index}")).as_deref(),
                Some(format!("n{}", index + 1).as_str()),
                "note {index} lost its forward link"
            );
        }
        // The last one points at a note nobody wrote: a dangling link is kept
        // as a row with no target, ready for the day that note is created.
        assert_eq!(link_target(store, "n99"), None);
    }

    /// A note whose link carries an id, and a title the note may not have.
    fn note_linking_to_id(id: &str, title: &str, target_id: &str, shown: &str) -> Note {
        let mut note = note_linking_to(id, title, shown);
        note.doc["content"][0]["content"][0]["attrs"]["noteId"] = target_id.into();
        note
    }

    #[test]
    fn a_link_by_id_to_a_later_note_resolves_even_under_an_older_title() {
        let temporary = temp_store();
        let store = &temporary.store;
        upsert_many(
            store,
            &[
                note_linking_to_id("first", "First", "last", "Title before the rename"),
                note_linking_to_id("last", "Last", "first", "First"),
            ],
        )
        .unwrap();
        assert_eq!(link_target(store, "first").as_deref(), Some("last"));
        assert_eq!(link_target(store, "last").as_deref(), Some("first"));

        // A namesake that arrives first does not take the link.
        upsert_many(
            store,
            &[
                note_linking_to_id("s", "S", "right", "Same title"),
                note_with("wrong", "Same title", "text"),
                note_with("right", "Same title", "text"),
            ],
        )
        .unwrap();
        assert_eq!(link_target(store, "s").as_deref(), Some("right"));

        // And when the target only arrives in a later batch of the import.
        upsert_many(store, &[note_linking_to_id("a", "A", "b", "Old B")]).unwrap();
        assert_eq!(link_target(store, "a"), None);
        upsert_many(store, &[note_with("b", "B", "text")]).unwrap();
        assert_eq!(link_target(store, "a").as_deref(), Some("b"));
    }

    #[test]
    fn a_note_linking_to_a_purged_one_can_still_be_saved() {
        let temporary = temp_store();
        let store = &temporary.store;
        let source = note_linking_to_id("source", "Source", "gone", "Gone");
        upsert_many(store, &[note_with("gone", "Gone", "text"), source.clone()]).unwrap();
        store
            .with(|connection| {
                connection.execute("DELETE FROM notes WHERE id = 'gone'", [])?;
                Ok(())
            })
            .unwrap();

        upsert(store, &source).unwrap();
        assert!(upsert_if_unchanged(store, &source, &source.updated_at).unwrap());
        assert_eq!(link_target(store, "source"), None);
    }

    #[test]
    fn a_failed_batch_leaves_the_library_exactly_as_it_was() {
        // One transaction means one failure mode. A half-imported vault is
        // worse than a refused one, because nothing says which half arrived.
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(store, &note_with("existing", "Existing", "kept")).unwrap();

        let mut doomed = note_with("doomed", "Doomed", "never");
        // A tag id with no row in `tags`: the join has a real foreign key.
        doomed.tag_ids = vec!["tag-that-does-not-exist".into()];
        let batch = vec![note_with("good", "Good", "also never"), doomed];

        assert!(upsert_many(store, &batch).is_err());
        assert_eq!(count(store, &NoteQuery::default()).unwrap(), 1);
        assert!(get(store, "good").unwrap().is_none());
    }

    #[test]
    fn click_resolution_and_the_backlink_index_agree_by_construction() {
        // They share one query. If they ever diverged, a link would navigate
        // somewhere the inspector does not list as a backlink.
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(store, &note_with("target", "Damping", "body")).unwrap();
        upsert(store, &note_linking_to("source", "Source", "damping")).unwrap();

        // Case-insensitive, exactly as the index resolved it.
        assert_eq!(
            resolve_wiki_title(store, "damping").unwrap().as_deref(),
            Some("target")
        );
        assert_eq!(link_target(store, "source").as_deref(), Some("target"));
    }

    #[test]
    fn resolving_a_title_nobody_has_is_an_answer_rather_than_an_error() {
        let temporary = temp_store();
        let store = &temporary.store;
        assert_eq!(resolve_wiki_title(store, "Nothing").unwrap(), None);
        // A blank title never reaches SQLite: an empty `[[]]` is not a link.
        assert_eq!(resolve_wiki_title(store, "   ").unwrap(), None);
    }

    #[test]
    fn an_empty_batch_is_a_no_op_rather_than_a_failure() {
        let temporary = temp_store();
        let store = &temporary.store;
        upsert_many(store, &[]).unwrap();
        assert_eq!(count(store, &NoteQuery::default()).unwrap(), 0);
    }

    #[test]
    fn review_and_undo_roll_back_both_documents_history_and_tasks_on_a_late_failure() {
        use crate::db::tasks;
        let temporary = temp_store();
        let store = &temporary.store;
        let lecture = note_with("lecture", "Lecture", "My notes");
        let mut transcript = note_with("spoken", "Transcript", "");
        transcript.doc = serde_json::json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":"Transcript of "},{"type":"wikiLink","attrs":{"title":"Lecture","noteId":"lecture"}}]},
            {"type":"paragraph","attrs":{"audioAnchor":"copy@9000"},"content":[{"type":"text","text":"C’est important."}]}
        ]});
        upsert_many(store, &[lecture.clone(), transcript.clone()]).unwrap();
        let apply = || {
            serde_json::from_value(serde_json::json!({
            "kind":"apply","noteId":"lecture","recordingId":"rec","transcriptId":"spoken",
            "transcriptRecordingId":"copy","label":"From the lecture","headings":["Transcript"],"prefixes":["Transcript of"],
            "items":[
                {"kind":"missed","id":"m","offsetMs":1000,"text":"A point","after":{"index":0,"text":"My notes","anchor":null}},
                {"kind":"stressed","id":"s","offsetMs":9000,"quote":"C'EST IMPORTANT"},
                {"kind":"task","id":"t","taskId":"reading","title":"Read chapter 2","dueAt":null}
            ]
        })).unwrap()
        };
        let now = "2026-07-28T12:00:00.000Z";
        let mut index = 0;
        let mut next = || {
            index += 1;
            format!("snap-{index}")
        };
        let sql = |statement: &str| {
            store
                .with(|conn| {
                    conn.execute_batch(statement)?;
                    Ok(())
                })
                .unwrap()
        };
        sql("CREATE TEMP TRIGGER fail_link BEFORE INSERT ON task_notes BEGIN SELECT RAISE(ABORT,'link failed'); END;");
        assert!(review(store, apply(), now, &mut next).is_err());
        assert!(tasks::get(store, "reading").unwrap().is_none());
        for original in [&lecture, &transcript] {
            assert_eq!(get(store, &original.id).unwrap().unwrap().doc, original.doc);
            assert!(list_snapshots(store, &original.id).unwrap().is_empty());
        }
        sql("DROP TRIGGER fail_link");
        let applied = review(store, apply(), now, &mut next).unwrap().unwrap();
        assert_eq!(applied.receipt.applied, ["m", "s", "t"]);
        assert_eq!(applied.notes.len(), 2);
        assert_eq!(tasks::list_note_links(store).unwrap()[0].note_id, "lecture");
        assert!(applied.notes[1]
            .doc
            .to_string()
            .contains("nb-mark-stressed"));
        let undo = || {
            serde_json::from_value(serde_json::json!({
                "kind":"undo","notes":applied.receipt.notes,"tasks":applied.receipt.tasks
            }))
            .unwrap()
        };
        sql("CREATE TEMP TRIGGER fail_trash BEFORE UPDATE OF trashed_at ON tasks BEGIN SELECT RAISE(ABORT,'trash failed'); END;");
        assert!(review(store, undo(), now, &mut next).is_err());
        for note in &applied.notes {
            assert_eq!(get(store, &note.id).unwrap().unwrap().doc, note.doc);
            assert_eq!(list_snapshots(store, &note.id).unwrap().len(), 1);
        }
        assert!(tasks::get(store, "reading")
            .unwrap()
            .unwrap()
            .trashed_at
            .is_none());
        sql("DROP TRIGGER fail_trash");
        review(store, undo(), now, &mut next).unwrap().unwrap();
        for original in [&lecture, &transcript] {
            assert_eq!(get(store, &original.id).unwrap().unwrap().doc, original.doc);
            let versions = list_snapshots(store, &original.id).unwrap();
            assert_eq!(versions.len(), 2);
            assert_eq!(versions[0].cause, "restore");
        }
        assert!(tasks::get(store, "reading")
            .unwrap()
            .unwrap()
            .trashed_at
            .is_some());
    }

    #[test]
    fn mention_batch_rolls_back_the_first_document_and_version_on_snapshot_failure() {
        let temporary = temp_store();
        let store = &temporary.store;
        let a = note_with("a", "Alpha", "Beta");
        let b = note_with("b", "Beta", "Alpha");
        upsert_many(store, &[a.clone(), b.clone()]).unwrap();
        let links: Vec<mentions::Link> = serde_json::from_value(serde_json::json!([
            {"sourceId":"a","targetId":"b","baseUpdatedAt":a.updated_at},
            {"sourceId":"b","targetId":"a","baseUpdatedAt":b.updated_at}
        ]))
        .unwrap();
        let mut calls = 0;
        let result = mentions::apply(store, &links, None, "2026-07-29T00:00:00.000Z", || {
            calls += 1;
            "same".into()
        });
        assert_eq!(calls, 2);
        assert!(result.is_err());
        for source in [a, b] {
            let saved = get(store, &source.id).unwrap().unwrap();
            assert_eq!(saved.doc, source.doc);
            assert_eq!(saved.updated_at, source.updated_at);
            assert!(list_snapshots(store, &source.id).unwrap().is_empty());
        }
    }

    #[test]
    fn merge_rolls_back_creation_and_first_source_if_second_archive_fails() {
        let temporary = temp_store();
        let store = &temporary.store;
        let mut a = note_with("a", "Alpha", "First");
        a.doc["content"][0]["type"] = "heading".into();
        let b = note_with("b", "Beta", "Second");
        upsert_many(store, &[a.clone(), b.clone()]).unwrap();
        let command = || {
            serde_json::from_value(serde_json::json!({
                "kind":"merge","ids":["b","a"],"id":"merged","untitled":"Untitled","agent":true,
                "fate":"archive","bases":{"a":a.updated_at,"b":b.updated_at}
            }))
            .unwrap()
        };
        let now = "2026-07-29T00:00:00.000Z";
        // Collide on the second snapshot after the new note and first
        // archive have both been written.
        assert!(apply_batch(store, command(), Some("run"), None, now, || "same".into()).is_err());
        assert!(get(store, "merged").unwrap().is_none());
        assert!(!get(store, "b").unwrap().unwrap().archived);
        assert!(list_snapshots(store, "b").unwrap().is_empty());
        let mut index = 0;
        let merged = apply_batch(store, command(), Some("run"), None, now, || {
            index += 1;
            format!("snap-{index}")
        })
        .unwrap()
        .unwrap()
        .unwrap();
        assert_eq!(merged.title, "Beta");
        assert_eq!(merged.doc["content"][2]["type"], "horizontalRule");
        assert_eq!(merged.doc["content"][4]["attrs"]["level"], 2);
        for id in ["a", "b"] {
            assert!(get(store, id).unwrap().unwrap().archived);
            let versions = list_snapshots(store, id).unwrap();
            assert_eq!(versions.len(), 1);
            assert_eq!(versions[0].cause, "agent");
            assert_eq!(versions[0].run_id.as_deref(), Some("run"));
        }
    }

    #[test]
    fn reimport_checks_preview_and_rolls_back_every_snapshot_and_link_on_failure() {
        let temporary = temp_store();
        let store = &temporary.store;
        let mut a = note_with("a", "Mine", "First");
        a.import_key = Some("vault:a".into());
        a.pinned = true;
        let mut b = note_with("b", "Beta", "Second");
        b.import_key = Some("vault:b".into());
        upsert_many(store, &[a.clone(), b.clone()]).unwrap();
        let now = "2026-07-29T00:00:00.000Z";
        let command = |base: &str| {
            serde_json::from_value(serde_json::json!({
                "kind":"reimport","updates":[
                    {"noteId":"a","baseUpdatedAt":a.updated_at,"importKey":"vault:a","tagIds":[],
                     "doc":note_linking_to_id("a", "Mine", "b", "Old title").doc},
                    {"noteId":"b","baseUpdatedAt":base,"importKey":"vault:b","tagIds":[],
                     "doc":note_with("b", "Beta", "Replacement").doc}
                ]
            }))
            .unwrap()
        };
        assert!(matches!(
            apply_batch(store, command("stale"), None, None, now, || unreachable!()).unwrap(),
            Err(NoteBatchError::Conflict { .. })
        ));
        assert!(
            apply_batch(store, command(&b.updated_at), None, None, now, || "same"
                .into())
            .is_err()
        );
        assert_eq!(get(store, "a").unwrap().unwrap().doc, a.doc);
        assert!(link_target(store, "a").is_none());
        assert!(list_snapshots(store, "a").unwrap().is_empty());
        let mut index = 0;
        let saved = apply_batch(store, command(&b.updated_at), None, Some("b"), now, || {
            index += 1;
            format!("snapshot-{index}")
        })
        .unwrap()
        .unwrap()
        .unwrap();
        assert_eq!(saved.plain_text, "Replacement");
        assert_eq!(
            saved.imported_at.as_deref(),
            Some(saved.updated_at.as_str())
        );
        assert_eq!(link_target(store, "a").as_deref(), Some("b"));
        assert!(get(store, "a").unwrap().unwrap().pinned);
        let before = get_snapshot(store, "snapshot-1").unwrap().unwrap();
        assert_eq!(before.cause, "import");
        assert_eq!(before.doc, a.doc);
    }

    #[test]
    fn creation_derives_content_resolves_forward_ids_and_refuses_overwrites() {
        let temporary = temp_store();
        let store = &temporary.store;
        let now = "2026-07-27T00:00:00.000Z";
        let inputs = serde_json::from_value(serde_json::json!([
            {"id":"a","doc":note_linking_to_id("a", "A", "b", "Old title").doc},
            {"id":"b","doc":note_with("b", "", "Derived title").doc,
             "importKey":"vault:b","importedAt":now,"createdAt":"2020-01-02T00:00:00Z"}
        ]))
        .unwrap();
        let created = create(store, inputs, now).unwrap();
        assert_eq!(created[1].title, "Derived title");
        assert_eq!(created[1].plain_text, "Derived title");
        assert_eq!(link_target(store, "a").as_deref(), Some("b"));
        let collision = serde_json::from_value(serde_json::json!([
            {"id":"c"}, {"id":"b","title":"Overwrite"}
        ]))
        .unwrap();
        assert!(create(store, collision, now).is_err());
        assert!(get(store, "c").unwrap().is_none());
        let saved = get(store, "b").unwrap().unwrap();
        assert_eq!(saved.title, "Derived title");
        assert_eq!(saved.import_key.as_deref(), Some("vault:b"));
        assert_eq!(saved.created_at, "2020-01-02T00:00:00Z");
        assert_eq!(saved.updated_at, now);
    }

    #[test]
    fn selection_is_atomic_and_does_not_consume_a_recovery() {
        let temporary = temp_store();
        let store = &temporary.store;
        let first = note_with("a", "A", "original");
        let second = note_with("b", "B", "second");
        upsert_many(store, &[first.clone(), second.clone()]).unwrap();
        let now = "2026-07-28T00:00:00.000Z";
        crate::db::journal::write(
            store,
            &crate::db::journal::JournalEntry {
                note_id: first.id.clone(),
                doc: first.doc.clone(),
                title: "Pending".into(),
                written_at: now.into(),
            },
        )
        .unwrap();
        let ids = vec![second.id.clone(), first.id.clone()];
        let trash = |trashed, base: &str| NoteSelection::Trash {
            ids: ids.clone(),
            trashed,
            bases: Some(
                [
                    (second.id.clone(), second.updated_at.clone()),
                    (first.id.clone(), base.into()),
                ]
                .into(),
            ),
        };
        assert!(matches!(
            apply_selection(store, &trash(true, "stale"), now).unwrap(),
            SelectionPlan::Conflict { .. }
        ));
        assert!(get(store, "b").unwrap().unwrap().trashed_at.is_none());
        apply_selection(store, &NoteSelection::Reorder { ids: ids.clone() }, now).unwrap();
        for trashed in [true, false] {
            let plan = apply_selection(store, &trash(trashed, &first.updated_at), now).unwrap();
            assert!(matches!(plan, SelectionPlan::Apply { changes } if changes.len() == 2));
            let saved = get(store, "a").unwrap().unwrap();
            assert_eq!(saved.trashed_at.is_some(), trashed);
            assert_eq!(saved.order, 1);
            assert_eq!(saved.updated_at, first.updated_at);
            assert_eq!(saved.doc, first.doc);
        }
        assert_eq!(crate::db::journal::pending(store).unwrap().len(), 1);
    }

    // Only the child arms this hook. exit skips destructors, so neither
    // Transaction::drop nor a graceful SQLite close can mask lost writes.
    thread_local! {
        static STOP: std::cell::Cell<&'static str> = const { std::cell::Cell::new("") };
    }
    pub(super) fn stop_writer(phase: &str) {
        if STOP.get() == phase {
            std::process::exit(73)
        }
    }

    #[test]
    fn editor_crash_matrix() {
        use crate::db::journal;
        let phases = [
            "journal", "snapshot", "document", "indexes", "retired", "commit",
        ];
        let change = || {
            serde_json::from_value(serde_json::json!({
            "noteId":"n","baseUpdatedAt":"2026-07-27T00:00:00.000Z","title":"After",
            "steps":[
                {"kind":"attrs","path":[],"attrs":{"target":300}},
                {"kind":"text","path":[0,0],"from":0,"to":6,"insert":"recovered"},
                {"kind":"content","path":[0],"from":1,"to":1,"insert":[{"type":"wikiLink","attrs":{"title":"Topology","noteId":null}}]}
            ]
        })).unwrap()
        };
        let now = "2026-07-27T00:00:01.000Z";
        if let Some(dir) = std::env::var_os("NB_STEP_CRASH_DIR") {
            let phase = std::env::var("NB_STEP_CRASH_PHASE").unwrap();
            let store = Store::open(
                &std::path::PathBuf::from(dir).join("writer.sqlite3"),
                Default::default(),
            )
            .unwrap();
            upsert(&store, &note_with("n", "Before", "before")).unwrap();
            upsert(&store, &note_with("target", "Topology", "text")).unwrap();
            STOP.set(phases.into_iter().find(|p| *p == phase).unwrap());
            assert!(journal::write_steps(&store, change(), now).unwrap());
            stop_writer("journal");
            save_steps(&store, change(), Some("session".into()), "history", now)
                .unwrap()
                .unwrap();
            stop_writer("commit");
            panic!("missed crash point");
        }

        for phase in phases {
            let tmp = temp_store();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "db::notes::tests::editor_crash_matrix"])
                .env("NB_STEP_CRASH_DIR", &tmp.directory)
                .env("NB_STEP_CRASH_PHASE", phase)
                .status()
                .unwrap();
            assert_eq!(status.code(), Some(73), "{phase}");
            let store =
                Store::open(&tmp.directory.join("writer.sqlite3"), Default::default()).unwrap();
            assert!(store.integrity_problems(false).unwrap().is_empty());
            let saved = get(&store, "n").unwrap().unwrap();
            let drafts = journal::pending(&store).unwrap();
            let versions = list_snapshots(&store, "n").unwrap();
            if phase == "commit" {
                assert!(drafts.is_empty());
                assert_eq!(saved.plain_text, "recovered");
                assert_eq!(saved.doc["attrs"]["target"], 300);
                assert_eq!(link_target(&store, "n").as_deref(), Some("target"));
                assert_eq!(versions.len(), 1);
                assert_eq!(
                    get_snapshot(&store, "history").unwrap().unwrap().title,
                    "Before"
                );
                assert!(!journal::write_steps(&store, change(), now).unwrap());
                assert!(
                    save_steps(&store, change(), Some("auto".into()), "stale", now)
                        .unwrap()
                        .is_none()
                );
                assert_eq!(list_snapshots(&store, "n").unwrap().len(), 1);
            } else {
                assert_eq!(saved.plain_text, "before", "{phase}");
                assert!(versions.is_empty());
                assert!(link_target(&store, "n").is_none());
                assert_eq!(drafts.len(), 1);
                assert_eq!(
                    drafts[0].doc["content"][0]["content"][0]["text"],
                    "recovered"
                );
                assert_eq!(
                    journal::recover(&store, &drafts[0], "rescue", now)
                        .unwrap()
                        .unwrap()
                        .plain_text,
                    "recovered"
                );
            }
        }
    }

    #[test]
    fn history_rolls_back_cursors_and_notes_together_and_rebuilds_links() {
        use notabene_core::note::undo::{UndoOutcome, UndoRequest};
        let tmp = temp_store();
        let store = &tmp.store;
        let now = "2026-07-28T00:00:00.000Z";
        upsert(store, &note_with("target", "Topology", "text")).unwrap();
        for id in ["a", "b"] {
            let note = note_with(id, "Before", "original");
            upsert(store, &note).unwrap();
            let edit_request=serde_json::from_value(serde_json::json!({
                "noteId":id,"baseUpdatedAt":note.updated_at,"patch":{"title":"After","doc":note_linking_to(id,"After","Topology").doc},
                "history":{"source":"agent"},"runId":"batch"
            })).unwrap();
            edit(store, edit_request, id, now).unwrap().unwrap();
        }
        let requests = |redo: bool| {
            ["a", "b"]
                .into_iter()
                .map(|id| UndoRequest {
                    note_id: id.into(),
                    base_updated_at: get(store, id).unwrap().unwrap().updated_at,
                    redo,
                    run_id: (!redo).then(|| "batch".into()),
                    fallback: None,
                })
                .collect::<Vec<_>>()
        };
        let mut stale = requests(false);
        stale[1].base_updated_at = "stale".into();
        assert!(matches!(
            move_history(store, stale, now, || "unused".into()).unwrap()[0],
            UndoOutcome::Conflict
        ));
        // A duplicate id fails the second snapshot after the first edit.
        assert!(move_history(store, requests(false), now, || "duplicate".into()).is_err());
        for id in ["a", "b"] {
            assert_eq!(list_snapshots(store, id).unwrap().len(), 1);
            assert_eq!(get(store, id).unwrap().unwrap().title, "After");
            assert_eq!(link_target(store, id).as_deref(), Some("target"));
        }
        let mut counter = 0;
        let mut snapshot = || {
            counter += 1;
            format!("move-{counter}")
        };
        for redo in [false, true] {
            let result = move_history(store, requests(redo), now, &mut snapshot).unwrap();
            assert!(result
                .iter()
                .all(|r| matches!(r, UndoOutcome::Applied { .. })));
            for id in ["a", "b"] {
                let note = get(store, id).unwrap().unwrap();
                assert_eq!(note.title, if redo { "After" } else { "Before" });
                assert_eq!(link_target(store, id).is_some(), redo);
                assert!(note.updated_at.as_str() > now);
            }
        }
    }

    #[test]
    fn the_students_undo_stops_at_an_agents_change() {
        use notabene_core::note::undo::{UndoOutcome, UndoRequest};
        let tmp = temp_store();
        let store = &tmp.store;
        let note = note_with("n", "Mine", "original");
        upsert(store, &note).unwrap();
        let write = |title: &str, history: serde_json::Value, run: Option<&str>, at: &str| {
            let base = get(store, "n").unwrap().unwrap().updated_at;
            let request = serde_json::from_value(serde_json::json!({
                "noteId": "n", "baseUpdatedAt": base, "patch": {"title": title},
                "history": history, "runId": run
            }))
            .unwrap();
            edit(store, request, &format!("snap-{title}"), at)
                .unwrap()
                .unwrap();
        };
        write(
            "Agent",
            serde_json::json!({"source": "agent"}),
            Some("run"),
            "2026-07-28T00:00:01.000Z",
        );
        write(
            "Typed",
            serde_json::json!({"source": "user"}),
            None,
            "2026-07-28T00:00:02.000Z",
        );
        let undo = |run: Option<&str>, at: &str| {
            let request = UndoRequest {
                note_id: "n".into(),
                base_updated_at: get(store, "n").unwrap().unwrap().updated_at,
                redo: false,
                run_id: run.map(str::to_owned),
                fallback: None,
            };
            move_history(store, vec![request], at, || format!("move-{at}"))
                .unwrap()
                .remove(0)
        };
        // ⌘Z takes back the student's own typing…
        assert!(matches!(
            undo(None, "2026-07-28T00:00:03.000Z"),
            UndoOutcome::Applied { .. }
        ));
        assert_eq!(get(store, "n").unwrap().unwrap().title, "Agent");
        // …and stops at the agent's change, which only the run's undo takes back.
        assert!(matches!(
            undo(None, "2026-07-28T00:00:04.000Z"),
            UndoOutcome::AgentChange
        ));
        assert_eq!(get(store, "n").unwrap().unwrap().title, "Agent");
        assert!(matches!(
            undo(Some("run"), "2026-07-28T00:00:05.000Z"),
            UndoOutcome::Applied { .. }
        ));
        assert_eq!(get(store, "n").unwrap().unwrap().title, "Mine");
    }

    #[test]
    fn edit_snapshots_only_the_winning_revision_and_rebuilds_links() {
        let temporary = temp_store();
        let store = &temporary.store;
        let original = note_with("n", "Before", "original");
        upsert(store, &original).unwrap();
        upsert(store, &note_with("target", "Topology", "text")).unwrap();
        let mut doc = note_linking_to("n", "After", "Topology").doc;
        doc["content"][0]["content"].as_array_mut().unwrap().insert(
            0,
            serde_json::json!({"type": "text", "text": "Further reading"}),
        );
        let request = || {
            serde_json::from_value(serde_json::json!({
                "noteId":"n", "baseUpdatedAt":original.updated_at,
                "patch":{"title":"After", "doc":doc},
                "history":{"source":"agent"}, "runId":"run"
            }))
            .unwrap()
        };
        let saved = edit(store, request(), "first", &original.updated_at)
            .unwrap()
            .unwrap();
        assert!(saved.updated_at > original.updated_at);
        assert_eq!(saved.plain_text, "Further reading");
        assert_eq!(link_target(store, "n").as_deref(), Some("target"));
        assert!(edit(store, request(), "stale", &original.updated_at)
            .unwrap()
            .is_none());
        assert_eq!(list_snapshots(store, "n").unwrap().len(), 1);
        let snapshot = get_snapshot(store, "first").unwrap().unwrap();
        assert_eq!(snapshot.title, original.title);
        assert_eq!(snapshot.doc, original.doc);
        assert_eq!(snapshot.cause, "agent");
        assert_eq!(snapshot.run_id.as_deref(), Some("run"));
    }

    #[test]
    fn failed_edit_rolls_back_snapshot_and_preserves_journal() {
        let temporary = temp_store();
        let store = &temporary.store;
        let original = note_with("n", "Before", "original");
        upsert(store, &original).unwrap();
        crate::db::journal::write(
            store,
            &crate::db::journal::JournalEntry {
                note_id: original.id.clone(),
                doc: original.doc.clone(),
                title: "Pending".into(),
                written_at: "2026-07-28T00:00:00.000Z".into(),
            },
        )
        .unwrap();
        let request = serde_json::from_value(serde_json::json!({
            "noteId":"n", "baseUpdatedAt":original.updated_at,
            "patch":{"title":"After", "tagIds":["missing-tag"]},
            "history":{"source":"user"}
        }))
        .unwrap();
        assert!(edit(store, request, "rolled-back", &original.updated_at).is_err());
        assert_eq!(get(store, "n").unwrap().unwrap().title, "Before");
        assert!(list_snapshots(store, "n").unwrap().is_empty());
        assert_eq!(crate::db::journal::pending(store).unwrap().len(), 1);
    }

    #[test]
    fn conditional_upsert_rejects_a_stale_writer_atomically() {
        let temporary = temp_store();
        let store = &temporary.store;
        let original = note_with("shared", "Original", "first");
        upsert(store, &original).unwrap();

        let mut first_writer = original.clone();
        first_writer.title = "First writer".into();
        first_writer.updated_at = "2026-07-27T00:01:00.000Z".into();
        assert!(upsert_if_unchanged(store, &first_writer, &original.updated_at).unwrap());

        let mut stale_writer = original.clone();
        stale_writer.title = "Stale writer".into();
        stale_writer.updated_at = "2026-07-27T00:02:00.000Z".into();
        assert!(!upsert_if_unchanged(store, &stale_writer, &original.updated_at).unwrap());
        assert_eq!(get(store, "shared").unwrap().unwrap().title, "First writer");
    }

    #[test]
    fn formatting_save_keeps_search_and_retires_the_recovery_entry() {
        let temporary = temp_store();
        let store = &temporary.store;
        let original = note_with("source", "Original", "photosynthesis");
        upsert(store, &original).unwrap();
        let mut formatted = original.clone();
        formatted.doc["content"][0]["content"][0]["marks"] =
            serde_json::json!([{ "type": "bold" }]);
        formatted.updated_at = "2026-07-27T00:01:00.000Z".into();
        crate::db::journal::write(
            store,
            &crate::db::journal::JournalEntry {
                note_id: formatted.id.clone(),
                doc: formatted.doc.clone(),
                title: formatted.title.clone(),
                written_at: formatted.updated_at.clone(),
            },
        )
        .unwrap();
        let query = NoteQuery {
            text: Some("photosynthesis".into()),
            ..NoteQuery::default()
        };
        assert!(upsert_if_unchanged(store, &formatted, &original.updated_at).unwrap());
        assert_eq!(search(store, &query).unwrap().len(), 1);
        assert_eq!(get(store, "source").unwrap().unwrap().doc, formatted.doc);
        assert!(crate::db::journal::pending(store).unwrap().is_empty());

        let mut edited = formatted.clone();
        edited.doc["content"][0]["content"][0]["text"] = serde_json::json!("respiration");
        edited.plain_text = "respiration".into();
        edited.updated_at = "2026-07-27T00:02:00.000Z".into();
        assert!(upsert_if_unchanged(store, &edited, &formatted.updated_at).unwrap());
        assert!(search(store, &query).unwrap().is_empty());
        assert_eq!(
            search(
                store,
                &NoteQuery {
                    text: Some("respiration".into()),
                    ..query
                }
            )
            .unwrap()
            .len(),
            1
        );
    }

    #[test]
    fn hybrid_filters_before_limiting_and_preserves_lexical_priority() {
        use crate::db::semantic::{pending, publish, Embedding};
        let tmp = temp_store();
        let store = &tmp.store;
        for id in ["archived", "trash", "skip", "direct", "other", "match"] {
            let mut note = note_with(id, id, if id == "direct" { "energy" } else { "motion" });
            note.archived = id == "archived";
            note.trashed_at = (id == "trash").then(|| note.updated_at.clone());
            note.pinned = id != "other";
            upsert(store, &note).unwrap();
        }
        let vector = || Embedding {
            language: "en".into(),
            vector: vec![1., 0.],
        };
        let find = |input, limit| {
            query_hybrid(store, input, limit, |_| Some(("local", vector()))).unwrap()
        };
        assert_eq!(find("energy", 10).len(), 1);
        let batch = pending(store).unwrap();
        let vectors = batch
            .iter()
            .map(|source| {
                Some(if source.passages[0].1.starts_with("match") {
                    Embedding {
                        language: "en".into(),
                        vector: vec![0.8, 0.6],
                    }
                } else {
                    vector()
                })
            })
            .collect::<Vec<_>>();
        publish(store, "local", &batch, &vectors).unwrap();
        let rows = find("energy -skip is:pinned", 2);
        assert_eq!(
            rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["direct", "match"]
        );
        assert_eq!(rows[0].semantic_block, None);
        assert_eq!(rows[1].semantic_block, Some(0));
        assert_eq!(find("energy", 1)[0].id, "direct");
        assert_eq!(find("energy", 20).len(), 4);
        assert!(find("motionless is:archived", 10).is_empty());
        assert!(find("motionless is:trashed", 10).is_empty());
        let query = NoteQuery {
            text: Some("energy".into()),
            limit: Some(1),
            ..Default::default()
        };
        let hits = crate::db::semantic::search(store, &query, "local", &vector()).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "other");
        assert!(crate::db::semantic::search(store, &query, "old", &vector())
            .unwrap()
            .is_empty());
        for input in [
            "energy course:missing",
            "energy tag:missing",
            "energy before:2020-01-01",
            "detour OR diversion",
            r#""exact phrase""#,
        ] {
            assert!(find(input, 10).is_empty(), "{input}");
        }
        assert_eq!(
            query_hybrid(store, "energy", 10, |_| None).unwrap().len(),
            1
        );
    }

    #[test]
    fn longer_english_queries_admit_only_two_moderate_matches() {
        use crate::db::semantic::{pending, publish, Embedding};
        let tmp = temp_store();
        let store = &tmp.store;
        for id in ["a", "b", "c"] {
            upsert(store, &note_with(id, id, "lecture")).unwrap();
        }
        let batch = pending(store).unwrap();
        let vectors = batch
            .iter()
            .map(|_| {
                Some(Embedding {
                    language: "en".into(),
                    vector: vec![0.5, 0.75_f32.sqrt()],
                })
            })
            .collect::<Vec<_>>();
        publish(store, "local", &batch, &vectors).unwrap();
        let find = |input| {
            query_hybrid(store, input, 8, |_| {
                Some((
                    "local",
                    Embedding {
                        language: "en".into(),
                        vector: vec![1., 0.],
                    },
                ))
            })
            .unwrap()
        };
        assert!(find("chemical energy").is_empty());
        let rows = find("how do cells store energy");
        assert_eq!(
            rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["a", "b"]
        );
    }

    /// Ask sends the student's question whole, punctuation and elisions
    /// included, scoped to a course — never its any-word keyword bag, which
    /// the reader declines. The question must reach the vector scan.
    #[test]
    fn a_whole_question_reaches_the_meaning_reader_within_its_course() {
        use crate::db::semantic::{pending, publish, Embedding};
        let tmp = temp_store();
        let store = &tmp.store;
        store
            .with(|db| {
                db.execute_batch(
                    "INSERT INTO courses (id, name, color, created_at, updated_at)
                     VALUES ('eco', 'Économie', 'blue', 'now', 'now')",
                )?;
                Ok(())
            })
            .unwrap();
        for (id, course) in [("demand", Some("eco")), ("elsewhere", None)] {
            let mut note = note_with(id, id, "how buyers respond to a change in price");
            note.course_id = course.map(Into::into);
            upsert(store, &note).unwrap();
        }
        let vector = || Embedding {
            language: "en".into(),
            vector: vec![1., 0.],
        };
        let batch = pending(store).unwrap();
        let vectors: Vec<_> = batch.iter().map(|_| Some(vector())).collect();
        publish(store, "local", &batch, &vectors).unwrap();
        let question = "qu'est-ce que l'élasticité-prix ?";
        let query = NoteQuery {
            scope: Some("live".into()),
            text: Some(question.into()),
            course_id: Some(Some("eco".into())),
            ..Default::default()
        };
        assert_eq!(crate::db::semantic::query_text(&query), Some(question));
        let hits = crate::db::semantic::search(store, &query, "local", &vector()).unwrap();
        assert_eq!(
            hits.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(),
            ["demand"]
        );
        // The keyword bag Ask sends to text search gets nothing here, by design.
        let any = NoteQuery {
            text_match: Some("any".into()),
            ..query
        };
        assert!(crate::db::semantic::search(store, &any, "local", &vector())
            .unwrap()
            .is_empty());
    }

    #[test]
    fn pdf_hits_are_deduplicated_scoped_and_invalidated() {
        use crate::db::pdf_index::*;
        use notabene_docparse_client::PageText;
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(store, &note_with("n", "Lecture", "body")).unwrap();
        store.with(|db| {
            db.execute_batch("INSERT INTO assets(id,mime,bytes,created_at) VALUES ('x','application/pdf',10,'now'),('y','application/pdf',10,'now');
            INSERT INTO attachments(id,note_id,asset_id,name,created_at) VALUES ('a','n','x','deck.pdf','now');")?;
            Ok(())
        }).unwrap();
        let q = NoteQuery {
            text: Some("ecole".into()),
            sort: Some("relevance".into()),
            pdf_pages: Some(true),
            ..Default::default()
        };
        let pages = || {
            vec![
                PageText {
                    page: 14,
                    text: "École <script>".into(),
                },
                PageText {
                    page: 15,
                    text: "école another".into(),
                },
            ]
        };
        publish(store, "a", "x", pages()).unwrap();
        assert!(pending(store).unwrap().is_empty());
        assert_eq!(count(store, &q).unwrap(), 1);
        let rows = query(store, &q).unwrap();
        assert_eq!(rows[0].pdf_hit.as_ref().unwrap().page, 14);
        assert!(rows[0].snippet.contains("<mark>École</mark>"));
        assert!(query(
            store,
            &NoteQuery {
                course_id: Some(Some("other".into())),
                ..q.clone()
            }
        )
        .unwrap()
        .is_empty());
        store
            .with(|db| {
                db.execute("UPDATE attachments SET asset_id='y'", [])?;
                Ok(())
            })
            .unwrap();
        publish(store, "a", "x", pages()).unwrap();
        assert_eq!(count(store, &q).unwrap(), 0);
        assert_eq!(pending(store).unwrap().len(), 1);
        publish(store, "a", "y", pages()).unwrap();
        purge(store, "n").unwrap();
        store
            .with(|db| {
                assert_eq!(
                    db.query_row("SELECT count(*) FROM pdf_fts", [], |row| row
                        .get::<_, i64>(0))?,
                    0
                );
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn count_uses_the_query_filters_but_not_its_page_limit() {
        let temporary = temp_store();
        let store = &temporary.store;
        for index in 0..3 {
            upsert(
                store,
                &note_with(&format!("match-{index}"), "Vectors", "eigenvector lecture"),
            )
            .unwrap();
        }
        upsert(store, &note_with("other", "Topology", "compact set")).unwrap();

        let query = NoteQuery {
            text: Some("eigenvector".into()),
            limit: Some(1),
            offset: Some(1),
            ..NoteQuery::default()
        };
        assert_eq!(super::query(store, &query).unwrap().len(), 1);
        assert_eq!(count(store, &query).unwrap(), 3);
    }

    #[test]
    fn fts_is_diacritics_insensitive_and_returns_marked_snippets() {
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(
            store,
            &note_with(
                "fr-note",
                "Révisions",
                "Une notion recherchée accompagne ce résumé.",
            ),
        )
        .unwrap();

        for text in ["recherche", "resume"] {
            let rows = query(
                store,
                &NoteQuery {
                    text: Some(text.into()),
                    sort: Some("relevance".into()),
                    ..NoteQuery::default()
                },
            )
            .unwrap();
            assert_eq!(rows.len(), 1, "{text} should match its accented form");
            assert!(
                rows[0].snippet.contains("<mark>"),
                "search snippets should mark the matched token"
            );
        }
    }

    #[test]
    fn any_matching_joins_terms_with_or_and_still_treats_operators_as_data() {
        assert_eq!(
            fts_match_expression("eigen vector", TextMatch::All),
            "\"eigen\"* \"vector\"*"
        );
        assert_eq!(
            fts_match_expression("eigen vector", TextMatch::Any),
            "\"eigen\"* OR \"vector\"*"
        );
        // Retrieval keywords and task searches are literal, even when their
        // spelling coincides with an FTS operator.
        assert_eq!(
            fts_match_expression("OR NEAR", TextMatch::Any),
            "\"OR\"* OR \"NEAR\"*"
        );
        assert_eq!(
            fts_match_expression("say \"this\"", TextMatch::Any),
            "\"say\"* OR \"\"\"this\"\"\"*"
        );
    }

    #[test]
    fn search_syntax_matches_the_shared_corpus() {
        #[derive(serde::Deserialize)]
        struct CorpusNote {
            id: String,
            title: String,
            body: String,
        }

        #[derive(serde::Deserialize)]
        struct Case {
            input: String,
            ids: Vec<String>,
            #[serde(flatten)]
            query: NoteQuery,
        }

        #[derive(serde::Deserialize)]
        struct Corpus {
            notes: Vec<CorpusNote>,
            queries: Vec<Case>,
        }

        let corpus: Corpus = serde_json::from_str(include_str!(
            "../../../../src/lib/search/fixtures/search-syntax.json"
        ))
        .unwrap();
        let temporary = temp_store();
        let store = &temporary.store;
        for note in corpus.notes {
            upsert(store, &note_with(&note.id, &note.title, &note.body)).unwrap();
        }

        for Case {
            input,
            ids,
            mut query,
        } in corpus.queries
        {
            query.sort = Some("relevance".into());
            let mut listed = super::query(store, &query)
                .unwrap_or_else(|error| panic!("{input}: {error}"))
                .into_iter()
                .map(|note| note.id)
                .collect::<Vec<_>>();
            let mut ranked = search(store, &query)
                .unwrap_or_else(|error| panic!("{input}: {error}"))
                .into_iter()
                .map(|hit| hit.note.id)
                .collect::<Vec<_>>();
            listed.sort();
            ranked.sort();
            let mut native = query_text(store, &input, 50)
                .unwrap()
                .into_iter()
                .map(|note| note.id)
                .collect::<Vec<_>>();
            native.sort();
            assert_eq!(native, ids, "parsed search for {input}");
            assert_eq!(listed, ids, "listed results for {input}");
            assert_eq!(ranked, ids, "ranked results for {input}");

            query.limit = Some(1);
            query.offset = Some(1);
            assert_eq!(count(store, &query).unwrap(), ids.len() as i64, "{input}");
        }
    }

    #[test]
    fn a_structured_term_cannot_introduce_fts_syntax() {
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(store, &note_with("literal", "Lecture", "near and literal")).unwrap();
        upsert(store, &note_with("unrelated", "Lecture", "other words")).unwrap();

        let query: NoteQuery = serde_json::from_value(serde_json::json!({
            "text": "ignored fallback",
            "textExpression": {
                "groups": [[{ "text": "\"* (NEAR\0AND literal)", "phrase": true }]],
                "exclude": [{ "text": "\")* AND (NEAR other)", "phrase": false }]
            }
        }))
        .unwrap();

        let result = super::query(store, &query).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].id, "literal");
        assert!(result[0].snippet.contains("<mark>near and literal</mark>"));
    }

    #[test]
    fn exclusion_only_search_still_honours_scope_and_has_no_rank() {
        let temporary = temp_store();
        let store = &temporary.store;
        let mut archived = note_with("archived", "Lecture", "final");
        archived.archived = true;
        upsert(store, &archived).unwrap();
        upsert(store, &note_with("draft", "Lecture", "drafting")).unwrap();
        upsert(store, &note_with("live", "Lecture", "final")).unwrap();

        let query: NoteQuery = serde_json::from_value(serde_json::json!({
            "textExpression": {
                "groups": [],
                "exclude": [{ "text": "draft", "phrase": false }]
            }
        }))
        .unwrap();
        assert_eq!(count(store, &query).unwrap(), 1);
        let result = search(store, &query).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].note.id, "live");
        assert_eq!(result[0].note.snippet, "final");
        assert_eq!(result[0].score, 0.0);
    }

    #[test]
    fn ranked_search_weights_the_title_above_the_body() {
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(store, &note_with("body", "Semaine 3", "eigenvector")).unwrap();
        upsert(store, &note_with("title", "Eigenvector", "notes de cours")).unwrap();

        let rows = search(
            store,
            &NoteQuery {
                text: Some("eigenvector".into()),
                text_match: Some("any".into()),
                ..NoteQuery::default()
            },
        )
        .unwrap();

        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0].note.id, "title",
            "a title hit should outrank a body hit"
        );
        assert!(
            rows[0].score > rows[1].score,
            "scores should descend, and larger should mean closer"
        );
    }

    #[test]
    fn ranked_search_does_not_float_a_pinned_weak_match() {
        let temporary = temp_store();
        let store = &temporary.store;
        let mut pinned = note_with("pinned", "Divers", "eigenvector mentionné une fois");
        pinned.pinned = true;
        upsert(store, &pinned).unwrap();
        upsert(
            store,
            &note_with("strong", "Eigenvector", "eigenvector eigenvector"),
        )
        .unwrap();

        let rows = search(
            store,
            &NoteQuery {
                text: Some("eigenvector".into()),
                text_match: Some("any".into()),
                ..NoteQuery::default()
            },
        )
        .unwrap();
        assert_eq!(
            rows[0].note.id, "strong",
            "pinning marks a note as handy, not as relevant"
        );

        // …while the note list still floats it, which is the behaviour every
        // existing view depends on.
        let listed = query(
            store,
            &NoteQuery {
                text: Some("eigenvector".into()),
                sort: Some("relevance".into()),
                ..NoteQuery::default()
            },
        )
        .unwrap();
        assert_eq!(listed[0].id, "pinned");
    }

    #[test]
    fn any_matching_finds_what_all_matching_cannot() {
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(
            store,
            &note_with("lecture", "Algèbre", "un vecteur propre ne tourne pas"),
        )
        .unwrap();

        // The words a student remembers, not the words the lecturer used.
        let question = "vecteur direction rotation";
        assert!(
            query(
                store,
                &NoteQuery {
                    text: Some(question.into()),
                    ..NoteQuery::default()
                },
            )
            .unwrap()
            .is_empty(),
            "AND matching is expected to miss this — it is why retrieval needs OR"
        );

        let found = search(
            store,
            &NoteQuery {
                text: Some(question.into()),
                text_match: Some("any".into()),
                ..NoteQuery::default()
            },
        )
        .unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].note.id, "lecture");
        assert!(
            !found[0].note.snippet.contains("<mark>"),
            "a citation snippet is prose, not markup"
        );
    }

    #[test]
    fn all_matching_search_agrees_with_the_note_list() {
        let temporary = temp_store();
        let store = &temporary.store;
        upsert(store, &note_with("a", "Un", "recherche partagée")).unwrap();
        upsert(store, &note_with("b", "Deux", "recherche seule")).unwrap();
        upsert(store, &note_with("c", "Trois", "rien ici")).unwrap();

        let plain = |rows: Vec<NoteSummary>| {
            let mut ids: Vec<String> = rows.into_iter().map(|row| row.id).collect();
            ids.sort();
            ids
        };
        let listed = plain(
            query(
                store,
                &NoteQuery {
                    text: Some("recherche partagée".into()),
                    ..NoteQuery::default()
                },
            )
            .unwrap(),
        );
        let searched = plain(
            search(
                store,
                &NoteQuery {
                    text: Some("recherche partagée".into()),
                    ..NoteQuery::default()
                },
            )
            .unwrap()
            .into_iter()
            .map(|found| found.note)
            .collect(),
        );

        assert_eq!(
            listed, searched,
            "the shared builder must not change what the default path selects"
        );
    }

    /// The Rust half of the ranking-parity contract.
    ///
    /// `rankingParity.test.ts` reads the same file and asserts the same order
    /// against the in-memory adapter's own BM25. Two independent
    /// implementations will drift unless something pins them, and the drift
    /// would show up as `pnpm dev` and the desktop build disagreeing about
    /// which notes answer a question.
    #[test]
    fn ranking_matches_the_shared_corpus() {
        const CORPUS: &str =
            include_str!("../../../../src/lib/search/fixtures/ranking-corpus.json");
        let corpus: serde_json::Value =
            serde_json::from_str(CORPUS).expect("ranking corpus is not valid JSON");

        let temporary = temp_store();
        let store = &temporary.store;
        for note in corpus["notes"].as_array().expect("notes must be an array") {
            upsert(
                store,
                &note_with(
                    note["id"].as_str().unwrap(),
                    note["title"].as_str().unwrap(),
                    note["body"].as_str().unwrap(),
                ),
            )
            .expect("failed to seed a corpus note");
        }

        for query in corpus["queries"]
            .as_array()
            .expect("queries must be an array")
        {
            let terms: Vec<String> = query["terms"]
                .as_array()
                .unwrap()
                .iter()
                .map(|term| term.as_str().unwrap().to_string())
                .collect();
            let found = search(
                store,
                &NoteQuery {
                    text: Some(terms.join(" ")),
                    text_match: Some("any".into()),
                    ..NoteQuery::default()
                },
            )
            .expect("ranked search failed");
            let ids: Vec<&str> = found.iter().map(|hit| hit.note.id.as_str()).collect();

            assert_eq!(
                ids.first().copied(),
                query["expectTop"].as_str(),
                "wrong top result for {terms:?} (got {ids:?})"
            );
            for absent in query["expectAbsent"].as_array().unwrap() {
                let absent = absent.as_str().unwrap();
                assert!(
                    !ids.contains(&absent),
                    "{absent} should not match {terms:?} (got {ids:?})"
                );
            }
        }
    }

    /// Retrieval's fixed judgments against the database path the desktop app
    /// actually ships. The TypeScript harness reads this same corpus and adds
    /// fusion/packing; here the question is narrower: does FTS5 still surface
    /// every known-good note once realistic library size changes its BM25
    /// statistics?
    #[test]
    fn retrieval_quality_holds_at_three_thousand_notes() {
        const CORPUS: &str =
            include_str!("../../../../src/lib/ai/fixtures/retrieval-evaluation.json");
        const NOTE_COUNT: usize = 3_000;
        const CUTOFF: usize = 5;
        let corpus: serde_json::Value =
            serde_json::from_str(CORPUS).expect("retrieval corpus is not valid JSON");
        let notes = corpus["notes"].as_array().expect("notes must be an array");

        let temporary = temp_store();
        let store = &temporary.store;
        store
            .write(crate::db::LibraryChange::Notes, |transaction| {
                for note in notes {
                    let id = note["id"].as_str().unwrap();
                    let title = note["title"].as_str().unwrap();
                    let body = note["markdown"].as_str().unwrap();
                    transaction.execute(
                        "INSERT INTO notes (
                            id, title, doc_json, plain_text, pinned, archived,
                            created_at, updated_at, \"order\"
                         ) VALUES (?1, ?2, '{\"type\":\"doc\",\"content\":[]}', ?3, 0, 0,
                                   '2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z', 0)",
                        rusqlite::params![id, title, body],
                    )?;
                    let rowid = transaction.last_insert_rowid();
                    transaction.execute(
                        "INSERT INTO notes_fts(
                            rowid, title, plain_text, tags, course, attachments
                         ) VALUES (?1, ?2, ?3, '', '', '')",
                        rusqlite::params![rowid, title, body],
                    )?;
                }

                let vocabulary = [
                    "matrix vector transformation lecture example",
                    "acid base laboratory concentration notes",
                    "carbon cycle biology enzyme overview",
                    "court law petition contract outline",
                    "price demand economics calculation example",
                    "integrales theoreme analyse cours",
                ];
                for index in notes.len()..NOTE_COUNT {
                    let id = format!("distractor-{index}");
                    let title = format!("Lecture {index}");
                    let body = vocabulary[index % vocabulary.len()];
                    transaction.execute(
                        "INSERT INTO notes (
                            id, title, doc_json, plain_text, pinned, archived,
                            created_at, updated_at, \"order\"
                         ) VALUES (?1, ?2, '{\"type\":\"doc\",\"content\":[]}', ?3, 0, 0,
                                   '2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z', ?4)",
                        rusqlite::params![id, title, body, index as i64],
                    )?;
                    let rowid = transaction.last_insert_rowid();
                    transaction.execute(
                        "INSERT INTO notes_fts(
                            rowid, title, plain_text, tags, course, attachments
                         ) VALUES (?1, ?2, ?3, '', '', '')",
                        rusqlite::params![rowid, title, body],
                    )?;
                }
                Ok(())
            })
            .unwrap();

        let started = std::time::Instant::now();
        let mut hits = 0;
        for judgment in corpus["questions"]
            .as_array()
            .expect("questions must be an array")
        {
            let terms = judgment["terms"]
                .as_array()
                .unwrap()
                .iter()
                .map(|term| term.as_str().unwrap())
                .collect::<Vec<_>>()
                .join(" ");
            let found = search(
                store,
                &NoteQuery {
                    text: Some(terms.clone()),
                    text_match: Some("any".into()),
                    sort: Some("relevance".into()),
                    limit: Some(40),
                    ..NoteQuery::default()
                },
            )
            .expect("ranked retrieval search failed");
            let first_five: Vec<&str> = found
                .iter()
                .take(CUTOFF)
                .map(|hit| hit.note.id.as_str())
                .collect();
            let relevant = judgment["relevantNoteIds"].as_array().unwrap();
            if relevant
                .iter()
                .any(|id| first_five.contains(&id.as_str().unwrap()))
            {
                hits += 1;
            }
        }
        let elapsed = started.elapsed();
        eprintln!(
            "Retrieval 3k quality: {hits}/{} top-{CUTOFF} hits in {elapsed:?}",
            corpus["questions"].as_array().unwrap().len()
        );
        assert_eq!(
            hits,
            corpus["questions"].as_array().unwrap().len(),
            "retrieval lost a known-good source at 3,000 notes"
        );
        assert!(
            elapsed < std::time::Duration::from_millis(500),
            "eight 3,000-note retrievals took {elapsed:?}"
        );
    }

    #[test]
    fn ranked_search_refuses_a_query_with_nothing_to_rank() {
        let temporary = temp_store();
        assert!(search(
            &temporary.store,
            &NoteQuery {
                text: Some("   ".into()),
                ..NoteQuery::default()
            },
        )
        .is_err());
    }

    #[test]
    fn wiki_backlinks_are_id_backed_across_a_rename() {
        let temporary = temp_store();
        let store = &temporary.store;
        let mut target = note_with("target", "Analyse", "Cours cible");
        upsert(store, &target).unwrap();

        let mut source = note_with("source", "Index", "Voir Analyse");
        source.doc = serde_json::json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [{
                    "type": "wikiLink",
                    "attrs": { "noteId": "target", "title": "Analyse" }
                }]
            }]
        });
        upsert(store, &source).unwrap();
        assert_eq!(list_backlinks(store, "target").unwrap().len(), 1);

        target.title = "Analyse avancée".into();
        upsert(store, &target).unwrap();
        assert_eq!(
            list_backlinks(store, "target").unwrap().len(),
            1,
            "renaming a target must not break an id-backed wiki link"
        );
    }

    #[test]
    fn phase_d_snapshot_retention_and_trash_purge_are_destructive_only_on_schedule() {
        use chrono::Timelike;

        let temporary = temp_store();
        let store = &temporary.store;
        let mut note = note_with("phase-d", "History", "Current");
        upsert(store, &note).unwrap();

        let two_days_ago = chrono::Utc::now() - chrono::Duration::days(2);
        let same_hour_new = two_days_ago
            .with_minute(50)
            .unwrap()
            .with_second(0)
            .unwrap();
        let same_hour_old = two_days_ago
            .with_minute(10)
            .unwrap()
            .with_second(0)
            .unwrap();
        create_snapshot(
            store,
            "hour-new",
            &note.id,
            "auto",
            None,
            &same_hour_new.to_rfc3339(),
        )
        .unwrap();
        create_snapshot(
            store,
            "hour-old",
            &note.id,
            "auto",
            None,
            &same_hour_old.to_rfc3339(),
        )
        .unwrap();
        prune_snapshots(
            store,
            &note.id,
            &SnapshotRetentionPolicy {
                keep_all_days: 1.0,
                keep_hourly_days: 7.0,
                keep_daily_days: 90.0,
                forever: false,
            },
        )
        .unwrap();
        let versions = list_snapshots(store, &note.id).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].id, "hour-new");

        note.trashed_at = Some("2026-01-01T00:00:00Z".into());
        upsert(store, &note).unwrap();
        assert_eq!(purge_trash(store, "2026-02-01T00:00:00Z").unwrap(), 1);
        assert!(get(store, &note.id).unwrap().is_none());
    }

    #[test]
    #[ignore = "invoked by findRelatedTool.measure.test.ts with a synthetic library"]
    fn related_native_reads() {
        use crate::db::{graph, transfer};
        let root = std::path::PathBuf::from(std::env::var("NB_RELATED_DIR").unwrap());
        let (library, terms): (crate::db::model::Library, Vec<(String, String)>) =
            serde_json::from_slice(&std::fs::read(root.join("input.json")).unwrap()).unwrap();
        assert_eq!(library.notes.len(), 3000);
        let temporary = temp_store();
        let store = &temporary.store;
        transfer::import_library(store, &library, "replace").unwrap();
        let graph = graph::read(store, true).unwrap();
        let mut results = serde_json::Map::new();
        for (id, text) in terms {
            let hits = search(
                store,
                &NoteQuery {
                    text: Some(text),
                    text_match: Some("any".into()),
                    sort: Some("relevance".into()),
                    limit: Some(3000),
                    ..Default::default()
                },
            )
            .unwrap();
            let mentions = graph::list_unlinked_mentions(store, &id).unwrap();
            let links = list_backlinks(store, &id).unwrap();
            results.insert(
                id,
                serde_json::json!({"hits":hits,"mentions":mentions,"links":links}),
            );
        }
        std::fs::write(
            root.join("reads.json"),
            serde_json::to_vec(&(graph, results)).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn ten_thousand_note_search_stays_under_the_phase_c_budget() {
        let temporary = temp_store();
        let store = &temporary.store;
        store
            .write(crate::db::LibraryChange::Notes, |transaction| {
                for index in 0..10_000_i64 {
                    let id = format!("bench-{index}");
                    let french = index % 2 == 0;
                    let body = if index == 7_777 {
                        "cinétique quantique marqueurunique"
                    } else if french {
                        "cours français recherche résumé équations"
                    } else {
                        "english lecture research summary equations"
                    };
                    transaction.execute(
                        "INSERT INTO notes (
                            id, title, doc_json, plain_text, pinned, archived,
                            created_at, updated_at, \"order\"
                         ) VALUES (?1, ?2, '{\"type\":\"doc\",\"content\":[]}', ?3, 0, 0,
                                   '2026-07-27T00:00:00Z', '2026-07-27T00:00:00Z', ?4)",
                        rusqlite::params![id, format!("Note {index}"), body, index],
                    )?;
                    let rowid = transaction.last_insert_rowid();
                    transaction.execute(
                        "INSERT INTO notes_fts(
                            rowid, title, plain_text, tags, course, attachments
                         ) VALUES (?1, ?2, ?3, '', '', '')",
                        rusqlite::params![rowid, format!("Note {index}"), body],
                    )?;
                }
                Ok(())
            })
            .unwrap();

        // Warm SQLite's page cache; search-as-you-type measures steady-state
        // latency, not first-open disk I/O.
        let search = NoteQuery {
            text: Some("marqueurunique".into()),
            pdf_pages: Some(true),
            sort: Some("relevance".into()),
            limit: Some(20),
            ..NoteQuery::default()
        };
        query(store, &search).unwrap();
        let started = std::time::Instant::now();
        let rows = query(store, &search).unwrap();
        let elapsed = started.elapsed();
        eprintln!("Phase C 10k-note steady-state search: {elapsed:?}");
        assert_eq!(rows.len(), 1);
        assert!(
            elapsed < std::time::Duration::from_millis(50),
            "10k-note search took {elapsed:?}, over the 50 ms budget"
        );
    }
}
