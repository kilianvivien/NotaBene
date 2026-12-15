//! Store-backed MCP reads that need no live editor state.
mod read_note;

use std::collections::HashMap;

use serde_json::{json, Value};

use super::tools::{ListNotesParams, ReadNoteParams, SearchNotesParams};
use crate::db::{model::NoteQuery, notes, organization, DbError, Store};

pub(super) enum Read {
    Courses,
    Tags,
    ListNotes(ListNotesParams),
    SearchNotes(SearchNotesParams),
    Note(ReadNoteParams),
}

impl Read {
    pub fn method(&self) -> &'static str {
        match self {
            Self::Courses => "list_courses",
            Self::Tags => "list_tags",
            Self::ListNotes(_) => "list_notes",
            Self::SearchNotes(_) => "search_notes",
            Self::Note(_) => "read_note",
        }
    }

    pub fn note_id(&self) -> Option<&str> {
        match self {
            Self::Note(params) => Some(&params.note_id),
            _ => None,
        }
    }

    pub async fn run(self, store: Store) -> Result<Value, Value> {
        match &self {
            Self::ListNotes(params) => validate(params.scope.as_deref(), None, params.limit, 500)?,
            Self::SearchNotes(params) => validate(None, Some(&params.query), params.limit, 200)?,
            _ => {}
        }
        tokio::task::spawn_blocking(move || self.query(&store))
            .await
            .map_err(|_| failure("internal_error", "Native read failed"))?
    }

    fn query(self, store: &Store) -> Result<Value, Value> {
        match self {
            Self::Note(params) => read_note::read(store, params),
            Self::ListNotes(params) => {
                let query = NoteQuery {
                    course_id: params.course_id.map(Some),
                    scope: Some(params.scope.unwrap_or_else(|| "live".into())),
                    sort: Some("updated".into()),
                    limit: Some(params.limit.unwrap_or(100).into()),
                    offset: Some(params.offset.unwrap_or_default().into()),
                    ..Default::default()
                };
                Ok(json!(notes::query(store, &query).map_err(storage_error)?))
            }
            Self::SearchNotes(params) => Ok(json!(notes::query_text(
                store,
                &params.query,
                params.limit.unwrap_or(50)
            )
            .map_err(storage_error)?)),
            Self::Tags => Ok(json!(organization::list_tags(store).map_err(storage_error)?)),
            Self::Courses => {
                let (courses, sections) =
                    organization::list_courses_and_sections(store).map_err(storage_error)?;
                let mut grouped = HashMap::new();
                for section in sections {
                    grouped
                        .entry(section.course_id.clone())
                        .or_insert_with(Vec::new)
                        .push(section);
                }
                Ok(Value::Array(
                    courses
                        .into_iter()
                        .map(|course| {
                            let mut row = json!(course);
                            row["sections"] = json!(grouped.remove(&course.id).unwrap_or_default());
                            row
                        })
                        .collect(),
                ))
            }
        }
    }
}

// Preserve the webview's recoverable invalid_input payload for MCP clients.
fn validate(
    scope: Option<&str>,
    query: Option<&str>,
    limit: Option<u32>,
    max: u32,
) -> Result<(), Value> {
    let mut issues = Vec::new();
    if !matches!(scope, None | Some("live" | "archived" | "trashed")) {
        issues.push(json!({"code":"invalid_value", "values":["live","archived","trashed"],
            "path":["scope"], "message":r#"Invalid option: expected one of "live"|"archived"|"trashed""#}));
    }
    if query == Some("") {
        issues.push(
            json!({"origin":"string","code":"too_small","minimum":1,"inclusive":true,
            "path":["query"],"message":"Too small: expected string to have >=1 characters"}),
        );
    }
    if limit == Some(0) {
        issues.push(
            json!({"origin":"number","code":"too_small","minimum":0,"inclusive":false,
            "path":["limit"],"message":"Too small: expected number to be >0"}),
        );
    } else if limit.is_some_and(|n| n > max) {
        issues.push(
            json!({"origin":"number","code":"too_big","maximum":max,"inclusive":true,
            "path":["limit"],"message":format!("Too big: expected number to be <={max}")}),
        );
    }
    validate_issues(issues)
}

fn storage_error(err: DbError) -> Value {
    failure("storage_failed", &err.to_string())
}

fn validate_issues(issues: Vec<Value>) -> Result<(), Value> {
    if issues.is_empty() {
        return Ok(());
    }
    let message = issues
        .iter()
        .map(|issue| {
            format!(
                "{}: {}",
                issue["path"][0].as_str().unwrap(),
                issue["message"].as_str().unwrap()
            )
        })
        .collect::<Vec<_>>()
        .join("; ");
    Err(
        json!({"code":"invalid_input","recoverable":true,"message":format!("invalid arguments — {message}"),"details":issues}),
    )
}

fn failure(code: &str, message: &str) -> Value {
    json!({"code": code, "message": message, "recoverable": false})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::model::{Course, Section, Tag};

    fn list(args: Value) -> Read {
        Read::ListNotes(serde_json::from_value(args).unwrap())
    }

    fn search(query: &str, limit: Option<u32>) -> Read {
        Read::SearchNotes(SearchNotesParams {
            query: query.into(),
            limit,
        })
    }

    #[tokio::test]
    async fn invalid_note_parameters_are_recoverable_tool_errors() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
        for (read, field) in [
            (list(json!({"scope":"all"})), "scope"),
            (list(json!({"limit":501})), "limit"),
            (list(json!({"limit":0})), "limit"),
            (search("", None), "query"),
            (search("a", Some(201)), "limit"),
            (search("a", Some(0)), "limit"),
        ] {
            let error = read.run(store.clone()).await.unwrap_err();
            assert_eq!(error["code"], "invalid_input");
            assert_eq!(error["recoverable"], true);
            assert_eq!(error["details"][0]["path"], json!([field]));
        }
    }

    #[tokio::test]
    async fn note_pages_and_search_keep_summary_fields_scopes_and_filters() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
        let now = "2026-12-15T12:00:00.000Z";
        let course = serde_json::from_value(json!({
            "id":"c", "name":"Linear Algebra", "color":"#123456", "icon":"book",
            "order":0, "archived":false, "createdAt":now, "updatedAt":now
        }))
        .unwrap();
        organization::upsert_course(&store, &course).unwrap();
        organization::upsert_tag(
            &store,
            &Tag {
                id: "t".into(),
                namespace: Some("topic".into()),
                name: "Basis".into(),
                color: "#123456".into(),
            },
        )
        .unwrap();
        let mut rows = Vec::new();
        for i in 0..103 {
            let input: notabene_core::note::NewNote = serde_json::from_value(json!({
                "id":format!("n{i}"), "title":"Résumé",
                "updatedAt":format!("2026-12-15T12:00:00.{i:03}Z")
            }))
            .unwrap();
            let mut note = input.build(now).unwrap();
            note.archived = i == 101;
            note.trashed_at = (i == 102).then(|| now.to_string());
            if i >= 99 {
                note.course_id = Some("c".into());
                note.tag_ids = vec!["t".into()];
            }
            rows.push(note);
        }
        notes::upsert_many(&store, &rows).unwrap();
        let live = list(json!({})).run(store.clone()).await.unwrap();
        assert_eq!(live.as_array().unwrap().len(), 100);
        assert_eq!(live[0]["id"], "n100");
        assert_eq!(live[0]["updatedAt"], "2026-12-15T12:00:00.100Z");
        assert!(live[0]["snippet"].is_string());
        assert!(live[0].get("doc").is_none());
        let page = list(json!({"courseId":"c","offset":1,"limit":1}))
            .run(store.clone())
            .await
            .unwrap();
        assert_eq!(page, json!([live[1]]));
        assert_eq!(
            list(json!({"courseId":"missing"}))
                .run(store.clone())
                .await
                .unwrap(),
            json!([])
        );
        assert_eq!(
            search("resume", None)
                .run(store.clone())
                .await
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            50
        );
        let query = r#"course:"LINEAR algebra" topic:bASIS resume on:2026-12-15"#;
        assert_eq!(
            search(query, Some(1)).run(store.clone()).await.unwrap(),
            json!([live[0]])
        );
        for (scope, id) in [("archived", "n101"), ("trashed", "n102")] {
            let page = list(json!({"scope":scope}))
                .run(store.clone())
                .await
                .unwrap();
            assert_eq!(page[0]["id"], id);
            assert_eq!(
                search(&format!("{query} is:{scope}"), None)
                    .run(store.clone())
                    .await
                    .unwrap(),
                page
            );
        }
        for query in ["course:typo", "tag:Basis", "topic:Basis topic:unknown"] {
            assert_eq!(
                search(query, None).run(store.clone()).await.unwrap(),
                json!([])
            );
        }
    }

    #[tokio::test]
    async fn courses_match_the_bridge_projection_without_a_window() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
        for (id, order) in [("empty", 1), ("math", 0)] {
            let course: Course = serde_json::from_value(json!({
                "id": id, "name": id, "color": "#123456", "icon": "book",
                "order": order, "archived": order == 1, "professor": "Noether",
                "createdAt": "2026-12-15T12:00:00Z", "updatedAt": "2026-12-15T12:00:00Z",
                "meetings": [{"id":"lecture", "weekdays":[2], "start":600, "end":660,
                    "from":"2026-09-01", "until":"2026-12-31", "skip":["2026-12-22"]}]
            }))
            .unwrap();
            organization::upsert_course(&store, &course).unwrap();
        }
        for order in [2, 1] {
            organization::upsert_section(
                &store,
                &Section {
                    id: order.to_string(),
                    course_id: "math".into(),
                    name: format!("Week {order}"),
                    order,
                },
            )
            .unwrap();
        }
        let expected: Vec<_> = organization::list_courses(&store)
            .unwrap()
            .into_iter()
            .map(|course| {
                let mut row = json!(course);
                row["sections"] = json!(organization::list_sections(&store, &course.id).unwrap());
                row
            })
            .collect();
        let result = Read::Courses.run(store).await.unwrap();
        assert_eq!(result, json!(expected));
        assert_eq!(result[0]["sections"][0]["id"], "1");
        assert_eq!(result[0]["meetings"][0]["skip"][0], "2026-12-22");
        assert_eq!(result[1]["sections"], json!([]));
    }

    #[tokio::test]
    async fn tags_include_nullable_namespaces_without_a_window() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
        assert_eq!(Read::Tags.run(store.clone()).await.ok(), Some(json!([])));
        for (name, namespace) in [("quiz", Some("exam".into())), ("review", None)] {
            organization::upsert_tag(
                &store,
                &Tag {
                    id: name.into(),
                    name: name.into(),
                    namespace,
                    color: "#123456".into(),
                },
            )
            .unwrap();
        }
        let expected = organization::list_tags(&store).unwrap();
        assert_eq!(Read::Tags.run(store).await.ok(), Some(json!(expected)));
    }
}
