//! Reads against temporary stores, with no window.
use super::*;
use crate::db::model::{Course, Section, Tag};

pub(super) fn reader(store: &Store) -> Reader {
    Reader {
        store: store.clone(),
        documents: None,
        similarity: false,
    }
}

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
        let error = read.run(reader(&store)).await.unwrap_err();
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
    let live = list(json!({})).run(reader(&store)).await.unwrap();
    assert_eq!(live.as_array().unwrap().len(), 100);
    assert_eq!(live[0]["id"], "n100");
    assert_eq!(live[0]["updatedAt"], "2026-12-15T12:00:00.100Z");
    assert!(live[0]["snippet"].is_string());
    assert!(live[0].get("doc").is_none());
    let page = list(json!({"courseId":"c","offset":1,"limit":1}))
        .run(reader(&store))
        .await
        .unwrap();
    assert_eq!(page, json!([live[1]]));
    assert_eq!(
        list(json!({"courseId":"missing"}))
            .run(reader(&store))
            .await
            .unwrap(),
        json!([])
    );
    assert_eq!(
        search("resume", None)
            .run(reader(&store))
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        50
    );
    let query = r#"course:"LINEAR algebra" topic:bASIS resume on:2026-12-15"#;
    assert_eq!(
        search(query, Some(1)).run(reader(&store)).await.unwrap(),
        json!([live[0]])
    );
    for (scope, id) in [("archived", "n101"), ("trashed", "n102")] {
        let page = list(json!({"scope":scope}))
            .run(reader(&store))
            .await
            .unwrap();
        assert_eq!(page[0]["id"], id);
        assert_eq!(
            search(&format!("{query} is:{scope}"), None)
                .run(reader(&store))
                .await
                .unwrap(),
            page
        );
    }
    for query in ["course:typo", "tag:Basis", "topic:Basis topic:unknown"] {
        assert_eq!(
            search(query, None).run(reader(&store)).await.unwrap(),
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
    let result = Read::Courses.run(reader(&store)).await.unwrap();
    assert_eq!(result, json!(expected));
    assert_eq!(result[0]["sections"][0]["id"], "1");
    assert_eq!(result[0]["meetings"][0]["skip"][0], "2026-12-22");
    assert_eq!(result[1]["sections"], json!([]));
}

#[tokio::test]
async fn tags_include_nullable_namespaces_without_a_window() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
    assert_eq!(Read::Tags.run(reader(&store)).await.ok(), Some(json!([])));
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
    assert_eq!(
        Read::Tags.run(reader(&store)).await.ok(),
        Some(json!(expected))
    );
}

/// Every read refuses what its handler's Zod schema refuses, in the same
/// words: `src/lib/mcp/fixtures/tool-arguments.json` is written by
/// `toolArguments.test.ts` from the TypeScript handlers.
#[test]
fn arguments_are_refused_as_the_handlers_refuse_them() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../src/lib/mcp/fixtures/tool-arguments.json"
    ))
    .unwrap();
    fn decode<T: serde::de::DeserializeOwned>(args: &Value) -> T {
        serde_json::from_value(args.clone())
            .unwrap_or_else(|error| panic!("{args} does not decode: {error}"))
    }
    for case in cases {
        let args = &case["args"];
        let read = match case["tool"].as_str().unwrap() {
            "list_notes" => Read::ListNotes(decode(args)),
            "search_notes" => Read::SearchNotes(decode(args)),
            "read_note" => Read::Note(decode(args)),
            "list_tasks" => Read::Tasks(decode(args)),
            "list_versions" => Read::Versions(decode(args)),
            "read_version" => Read::Version(decode(args)),
            "list_annotations" => Read::Annotations(decode(args)),
            "read_attachment" => Read::Attachment(decode(args)),
            "find_mentions" => Read::Mentions(decode(args)),
            "find_related" => Read::Related(decode(args)),
            tool => panic!("no native read for {tool}"),
        };
        let actual = read.validate().err().unwrap_or(Value::Null);
        assert_eq!(actual, case["error"], "{} {args}", case["tool"]);
    }
}

fn store() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
    (dir, store)
}

fn note(args: Value) -> notabene_core::library::Note {
    serde_json::from_value::<notabene_core::note::NewNote>(args)
        .unwrap()
        .build("2026-12-15T12:00:00.000Z")
        .unwrap()
}

fn course(store: &Store, id: &str) {
    let now = "2026-12-15T12:00:00.000Z";
    let course = serde_json::from_value(json!({
        "id":id, "name":id, "color":"#123456", "icon":"book",
        "order":0, "archived":false, "createdAt":now, "updatedAt":now
    }))
    .unwrap();
    organization::upsert_course(store, &course).unwrap();
}

fn paragraph(text: &str) -> Value {
    json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]})
}

async fn read(store: &Store, read: Read) -> Result<Value, Value> {
    read.run(reader(store)).await
}

fn task(id: &str, args: Value) -> notabene_core::library::Task {
    let mut value = json!({
        "id": id, "title": id, "details": "", "status": "todo", "priority": "none",
        "courseId": null, "parentId": null, "tagIds": [], "dueAt": null, "remindAt": null,
        "remindedAt": null, "recurrence": null, "completedAt": null,
        "lastCompletedAt": null, "trashedAt": null,
        "createdAt": "2026-12-01T00:00:00.000Z", "updatedAt": "2026-12-01T00:00:00.000Z",
        "order": 0,
    });
    for (key, field) in args.as_object().unwrap() {
        value[key] = field.clone();
    }
    serde_json::from_value(value).unwrap()
}

fn ids(value: &Value) -> Vec<&str> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["id"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn tasks_tell_null_from_absent_and_compare_due_dates_as_instants() {
    let (_dir, store) = store();
    course(&store, "c");
    notes::upsert(&store, &note(json!({"id":"n","title":"Lecture"}))).unwrap();
    for task in [
        task(
            "top",
            json!({"courseId":"c","dueAt":"2026-12-10T08:00:00.000Z"}),
        ),
        task(
            "sub",
            json!({"parentId":"top","dueAt":"2026-12-10T09:30:00.000Z"}),
        ),
        task("done", json!({"status":"done","order":1})),
        task("gone", json!({"trashedAt":"2026-12-02T00:00:00.000Z"})),
    ] {
        crate::db::tasks::upsert(&store, &task).unwrap();
    }
    crate::db::tasks::set_manual_note_links(&store, "sub", &["n".into()]).unwrap();
    // An inline chip links its task when the note is saved after it exists.
    let chip = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"taskRef","attrs":{"taskId":"done","label":"done"}}]}]});
    notes::upsert(&store, &note(json!({"id":"m","title":"Chips","doc":chip}))).unwrap();
    let list = |args: Value| Read::Tasks(serde_json::from_value(args).unwrap());

    assert_eq!(
        ids(&read(&store, list(json!({}))).await.unwrap()),
        ["top", "sub", "done"]
    );
    // `null` is a filter of its own: unfiled, or top level.
    let unfiled = read(&store, list(json!({"courseId":null}))).await.unwrap();
    assert_eq!(ids(&unfiled), ["sub", "done"]);
    let top = read(&store, list(json!({"parentId":null}))).await.unwrap();
    assert_eq!(ids(&top), ["top", "done"]);
    assert_eq!(
        ids(&read(&store, list(json!({"parentId":"top"}))).await.unwrap()),
        ["sub"]
    );
    assert_eq!(
        ids(&read(&store, list(json!({"noteId":"n"}))).await.unwrap()),
        ["sub"]
    );
    // 10:00 in Paris is 09:00 UTC: the subtask at 09:30 is not before it.
    let due = list(json!({"dueBefore":"2026-12-10T10:00:00+01:00"}));
    assert_eq!(ids(&read(&store, due).await.unwrap()), ["top"]);
    let done = list(json!({"status":["done"]}));
    assert_eq!(ids(&read(&store, done).await.unwrap()), ["done"]);
    let trashed = list(json!({"scope":"trashed"}));
    assert_eq!(ids(&read(&store, trashed).await.unwrap()), ["gone"]);
    assert_eq!(
        read(&store, list(json!({"scope":"all"})))
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        4
    );
    // Each order, against what `tasks::list` gives for the same query.
    for sort in ["due", "created", "updated", "priority", "manual"] {
        let sorted = read(&store, list(json!({"sort":sort,"scope":"all"})))
            .await
            .unwrap();
        let query = crate::db::model::TaskQuery {
            sort: Some(sort.into()),
            scope: Some("all".into()),
            limit: Some(200),
            offset: Some(0),
            ..Default::default()
        };
        assert_eq!(
            sorted,
            json!(crate::db::tasks::list(&store, &query).unwrap()),
            "{sort}"
        );
    }
    let page = list(json!({"limit":1,"offset":1}));
    assert_eq!(ids(&read(&store, page).await.unwrap()), ["sub"]);
}

#[tokio::test]
async fn versions_list_newest_first_and_stay_with_their_note() {
    let (_dir, store) = store();
    for id in ["n", "other"] {
        notes::upsert(
            &store,
            &note(json!({"id":id,"title":"First","doc":paragraph("one")})),
        )
        .unwrap();
    }
    notes::create_snapshot(
        &store,
        "v1",
        "n",
        "autosave",
        None,
        "2026-12-15T12:01:00.000Z",
    )
    .unwrap();
    notes::upsert(
        &store,
        &note(json!({"id":"n","title":"Second","doc":paragraph("two")})),
    )
    .unwrap();
    notes::create_snapshot(
        &store,
        "v2",
        "n",
        "agent",
        Some("run"),
        "2026-12-15T12:02:00.000Z",
    )
    .unwrap();
    notes::create_snapshot(
        &store,
        "w",
        "other",
        "autosave",
        None,
        "2026-12-15T12:03:00.000Z",
    )
    .unwrap();

    let versions = |args: Value| Read::Versions(serde_json::from_value(args).unwrap());
    let all = read(&store, versions(json!({"noteId":"n"}))).await.unwrap();
    assert_eq!(all["noteId"], "n");
    assert!(all["currentUpdatedAt"].is_string());
    assert_eq!(all["omitted"], 0);
    assert_eq!(
        all["versions"][0],
        json!({"versionId":"v2","title":"Second","cause":"agent",
            "savedAt":"2026-12-15T12:02:00.000Z","agentRunId":"run"})
    );
    assert_eq!(all["versions"][1]["agentRunId"], Value::Null);
    let one = read(&store, versions(json!({"noteId":"n","limit":1})))
        .await
        .unwrap();
    assert_eq!(
        (one["versions"].as_array().unwrap().len(), &one["omitted"]),
        (1, &json!(1))
    );
    let missing = read(&store, versions(json!({"noteId":"none"})))
        .await
        .unwrap_err();
    assert_eq!(
        (&missing["code"], &missing["recoverable"]),
        (&json!("not_found"), &json!(true))
    );

    let version = |args: Value| Read::Version(serde_json::from_value(args).unwrap());
    let first = read(&store, version(json!({"noteId":"n","versionId":"v1"})))
        .await
        .unwrap();
    assert_eq!(first["markdown"].as_str().unwrap().trim(), "one");
    assert_eq!(first["title"], "First");
    let blocks = read(
        &store,
        version(json!({"noteId":"n","versionId":"v1","format":"blocks"})),
    )
    .await
    .unwrap();
    assert!(blocks.get("markdown").is_none() && blocks["blocks"].is_array());
    // Another note's version is not reachable through this one.
    let foreign = read(&store, version(json!({"noteId":"n","versionId":"w"})))
        .await
        .unwrap_err();
    assert_eq!(foreign["code"], "not_found");
    assert_eq!(foreign["message"], "no snapshot w");
}

#[tokio::test]
async fn mentions_are_found_without_a_window() {
    let (_dir, store) = store();
    notes::upsert_many(
        &store,
        &[
            note(json!({"id":"a","title":"Eigenvalues"})),
            note(json!({"id":"b","title":"Spectral theorem",
                "doc":paragraph("Every symmetric matrix has real eigenvalues.")})),
        ],
    )
    .unwrap();
    let mentions = Read::Mentions(serde_json::from_value(json!({})).unwrap());
    let found = read(&store, mentions).await.unwrap();
    let text = found.to_string();
    assert!(text.contains("\"a\"") && text.contains("\"b\""), "{found}");
    let scoped = Read::Mentions(serde_json::from_value(json!({"noteIds":["a"]})).unwrap());
    assert_eq!(read(&store, scoped).await.unwrap(), found);
    let elsewhere = Read::Mentions(serde_json::from_value(json!({"courseId":"x"})).unwrap());
    assert_ne!(read(&store, elsewhere).await.unwrap(), found);
}

/// The corpus `parity.json` carries, in a new store: with its unlabelled
/// edge cases (`fixtures/extra.ts`), or without them, as the floors were
/// measured.
fn corpus_store(extra: bool) -> (tempfile::TempDir, Store, Vec<Value>) {
    let (dir, store) = store();
    let corpus: Value = serde_json::from_str(include_str!(
        "../../../../src/lib/related/fixtures/parity.json"
    ))
    .unwrap();
    let corpus: Vec<Value> = corpus["notes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| extra || entry["related"].is_array())
        .cloned()
        .collect();
    let mut courses: Vec<&str> = corpus
        .iter()
        .filter_map(|entry| entry["courseId"].as_str())
        .collect();
    courses.sort_unstable();
    courses.dedup();
    for id in courses {
        course(&store, id);
    }
    let rows: Vec<_> = corpus
        .iter()
        .map(|entry| {
            note(json!({"id":entry["id"],"title":entry["title"],
                "courseId":entry["courseId"],"doc":entry["doc"]}))
        })
        .collect();
    notes::upsert_many(&store, &rows).unwrap();
    (dir, store, corpus)
}

/// Both tools answer on SQLite what the TypeScript tools answer in memory
/// (`src/lib/related/fixtures/tools.json`, from
/// `findRelatedTool.measure.test.ts`).
#[tokio::test]
async fn related_and_mentions_answer_as_the_handlers_do() {
    let (_dir, store, _) = corpus_store(true);
    let calls: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../src/lib/related/fixtures/tools.json"
    ))
    .unwrap();
    for call in calls {
        let args = call["args"].clone();
        let read = match call["tool"].as_str().unwrap() {
            "find_related" => Read::Related(serde_json::from_value(args.clone()).unwrap()),
            "find_mentions" => Read::Mentions(serde_json::from_value(args.clone()).unwrap()),
            tool => panic!("unexpected {tool}"),
        };
        let answer = read.run(reader(&store)).await.unwrap();
        assert_eq!(answer, call["result"], "{} {args}", call["tool"]);
    }
}

/// `find_related` on SQLite holds the floors the TypeScript tool holds on
/// the labelled corpus (`findRelatedTool.measure.test.ts`). Never tune on
/// the held half.
#[tokio::test]
async fn related_notes_hold_the_corpus_floors() {
    let (_dir, store, corpus) = corpus_store(false);
    for held in [false, true] {
        let (mut shown, mut right, mut wanted) = (0, 0, 0);
        for entry in corpus.iter().filter(|entry| entry["held"] == held) {
            let find =
                Read::Related(serde_json::from_value(json!({"noteId":entry["id"]})).unwrap());
            let result = read(&store, find).await.unwrap();
            let labels = entry["related"].as_array().unwrap();
            let related = result["related"].as_array().unwrap();
            shown += related.len();
            right += related
                .iter()
                .filter(|row| labels.contains(&row["noteId"]))
                .count();
            wanted += labels.len();
            if std::env::var("NB_RELATED").is_ok() {
                let shown: Vec<String> = related
                    .iter()
                    .map(|row| {
                        format!(
                            "{}[{}]",
                            row["noteId"].as_str().unwrap(),
                            row["reason"].as_str().unwrap()
                        )
                    })
                    .collect();
                eprintln!("{}: {} / {:?}", entry["id"], shown.join(" "), labels);
            }
        }
        let precision = right as f64 / shown.max(1) as f64;
        let recall = right as f64 / wanted.max(1) as f64;
        assert!(
            precision >= 0.85 && recall >= 0.9,
            "held={held}: precision {precision:.2}, recall {recall:.2}"
        );
    }
}

#[tokio::test]
async fn attachments_are_read_through_the_helper_and_paged_in_utf16() {
    let (dir, store) = store();
    notes::upsert(&store, &note(json!({"id":"n","title":"Lecture"}))).unwrap();
    // 999 units, then a character of two: the 1,000th unit is half of it.
    let text = format!("# Week\n\n{}🧪 divide.\n", "a".repeat(991));
    let text = text.as_str();
    let asset_id = "ab".repeat(32);
    let assets = dir.path().join("assets");
    let path = crate::commands::sharded_asset_path(&assets, &asset_id).unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, text).unwrap();
    let now = "2026-12-15T12:00:00.000Z";
    // `cd…` is recorded but its file is gone from disk.
    for id in [asset_id.clone(), "cd".repeat(32)] {
        crate::db::assets::upsert_asset(
            &store,
            &serde_json::from_value(json!({"id":id,"mime":"text/markdown",
                "bytes":text.len(),"createdAt":now}))
            .unwrap(),
        )
        .unwrap();
    }
    let attach = |id: &str, asset: &str, marks: Value| {
        let attachment = serde_json::from_value(json!({
            "id":id, "noteId":"n", "assetId":asset, "name":"week.md", "createdAt":now,
            "annotations":marks, "url":null, "fetchedAt":null,
        }))
        .unwrap();
        crate::db::assets::upsert_attachment(&store, &attachment).unwrap();
    };
    attach("a", &asset_id, json!([]));
    attach("gone", &"cd".repeat(32), json!([]));
    let reader = Reader {
        documents: Some(Documents::new(assets, Default::default())),
        ..reader(&store)
    };
    let page = |args: Value| Read::Attachment(serde_json::from_value(args).unwrap());

    let first = page(json!({"noteId":"n","attachmentId":"a","maxChars":1000}))
        .run(reader.clone())
        .await
        .unwrap();
    assert_eq!(first["text"], text[..999]);
    assert_eq!(first["nextOffset"], 999);
    assert_eq!(first["totalChars"], text.encode_utf16().count());
    let second = page(json!({"noteId":"n","attachmentId":"a","offset":999,"maxChars":1000}))
        .run(reader.clone())
        .await
        .unwrap();
    assert!(second["text"].as_str().unwrap().starts_with("🧪"));
    assert_eq!(second["nextOffset"], Value::Null);

    let missing = page(json!({"noteId":"n","attachmentId":"gone"}))
        .run(reader.clone())
        .await
        .unwrap_err();
    assert_eq!(
        (&missing["code"], &missing["message"]),
        (&json!("not_found"), &json!("attachment_missing"))
    );
    let elsewhere = page(json!({"noteId":"other","attachmentId":"a"}))
        .run(reader.clone())
        .await
        .unwrap_err();
    assert_eq!(elsewhere["code"], "not_found");
    let annotations = Read::Annotations(serde_json::from_value(json!({"noteId":"n"})).unwrap())
        .run(reader)
        .await
        .unwrap();
    assert_eq!(annotations.as_array().unwrap().len(), 2);
    assert_eq!(annotations[0]["attachmentId"], "a");
}
