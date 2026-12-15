//! Store-backed MCP reads that need no live editor state.
use std::collections::HashMap;

use serde_json::{json, Value};

use crate::db::{organization, DbResult, Store};

#[derive(Clone, Copy)]
pub(super) enum Read {
    Courses,
    Tags,
}

impl Read {
    pub fn method(self) -> &'static str {
        match self {
            Self::Courses => "list_courses",
            Self::Tags => "list_tags",
        }
    }

    pub async fn run(self, store: Store) -> Result<Value, Value> {
        tokio::task::spawn_blocking(move || self.query(&store))
            .await
            .map_err(|_| failure("internal_error", "Native read failed"))?
            .map_err(|err| failure("storage_failed", &err.to_string()))
    }

    fn query(self, store: &Store) -> DbResult<Value> {
        match self {
            Self::Tags => Ok(json!(organization::list_tags(store)?)),
            Self::Courses => {
                let (courses, sections) = organization::list_courses_and_sections(store)?;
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

fn failure(code: &str, message: &str) -> Value {
    json!({"code": code, "message": message, "recoverable": false})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::model::{Course, Section, Tag};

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
