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
        semantic: None,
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
    let hybrid = Read::SearchNotes(
        serde_json::from_value(json!({
            "query":query, "semantic":true, "limit":1
        }))
        .unwrap(),
    );
    assert_eq!(hybrid.run(reader(&store)).await.unwrap(), json!([live[0]]));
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
    // Task times without an offset are the student's local time, and the
    // fixture was written in Paris: run the comparison there, whatever the
    // machine's zone, so both daylight-saving changes are held.
    const ZONE: &str = "Europe/Paris";
    if std::env::var("TZ").as_deref() != Ok(ZONE) {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "mcp::native::tests::arguments_are_refused_as_the_handlers_refuse_them",
                "--test-threads=1",
            ])
            .env("TZ", ZONE)
            .status()
            .unwrap();
        assert!(status.success(), "the comparison failed in {ZONE}");
        return;
    }
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../src/lib/mcp/fixtures/tool-arguments.json"
    ))
    .unwrap();
    fn decode<T: serde::de::DeserializeOwned>(args: &Value) -> T {
        serde_json::from_value(args.clone())
            .unwrap_or_else(|error| panic!("{args} does not decode: {error}"))
    }
    for case in cases {
        if case["tool"] == "export_notes" {
            continue;
        } // exports::tests
        let args = &case["args"];
        let study = match case["tool"].as_str().unwrap() {
            "define" => Some(Study::Define(decode(args))),
            "generate_flashcards" => Some(Study::Cards(decode(args))),
            "synthesize_notes" => Some(Study::Summary(decode(args))),
            "visualize_note" => Some(Study::Visual(decode(args))),
            "review_lecture" => Some(Study::Review(decode(args))),
            _ => None,
        };
        if let Some(study) = study {
            match study.parse() {
                Ok(parsed) => assert_eq!(parsed, case["value"], "{} {args}", study.method()),
                Err(error) => assert_eq!(error, case["error"], "{} {args}", study.method()),
            }
            continue;
        }
        let write = match case["tool"].as_str().unwrap() {
            "create_task" => Some(Write::CreateTask(decode(args))),
            "update_task" => Some(Write::UpdateTask(decode(args))),
            "complete_task" => Some(Write::CompleteTask(decode(args))),
            "link_task_note" => Some(Write::LinkTaskNote(decode(args))),
            "trash_notes" => Some(Write::TrashNotes(decode(args))),
            "restore_notes" => Some(Write::RestoreNotes(decode(args))),
            "archive_notes" => Some(Write::ArchiveNotes(decode(args))),
            "manage_tags" => Some(Write::ManageTags(decode(args))),
            "create_course" => Some(Write::CreateCourse(decode(args))),
            "organize" => Some(Write::Organize(decode(args))),
            "update_note" => Some(Write::UpdateNote(decode(args))),
            "link_mentions" => Some(Write::LinkMentions(decode(args))),
            "merge_notes" => Some(Write::MergeNotes(decode(args), "Note sans titre".into())),
            "create_note" => Some(Write::CreateNote(decode(args))),
            _ => None,
        };
        if let Some(write) = write {
            match write.parse() {
                Ok(value) => {
                    assert_eq!(Value::Null, case["error"], "{} {args}", case["tool"]);
                    assert_eq!(value, case["value"], "{} {args}", case["tool"]);
                }
                Err(error) => assert_eq!(error, case["error"], "{} {args}", case["tool"]),
            }
            continue;
        }
        let read = Read::decode(case["tool"].as_str().unwrap(), args.clone()).unwrap();
        let actual = read.validate().err().unwrap_or(Value::Null);
        assert_eq!(actual, case["error"], "{} {args}", case["tool"]);
    }
}

pub(super) fn store() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("library.sqlite"), Default::default()).unwrap();
    (dir, store)
}

pub(super) fn note(args: Value) -> notabene_core::library::Note {
    serde_json::from_value::<notabene_core::note::NewNote>(args)
        .unwrap()
        .build("2026-12-15T12:00:00.000Z")
        .unwrap()
}

pub(super) fn course(store: &Store, id: &str) {
    let now = "2026-12-15T12:00:00.000Z";
    let course = serde_json::from_value(json!({
        "id":id, "name":id, "color":"#123456", "icon":"book",
        "order":0, "archived":false, "createdAt":now, "updatedAt":now
    }))
    .unwrap();
    organization::upsert_course(store, &course).unwrap();
}

pub(super) fn paragraph(text: &str) -> Value {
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

#[test]
fn a_closed_window_reports_nothing_open() {
    let state = closed_window_state("2.0.0");
    let fields: Vec<&str> = state
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(fields, APP_STATE_FIELDS);
    assert_eq!(state["windowOpen"], false);
    assert_eq!(state["appVersion"], "2.0.0");
    assert_eq!(state["selection"], json!([]));
    assert!(state["notice"].as_str().unwrap().contains("still work"));
}

fn write(tool: &str, args: Value) -> Write {
    Write::decode(tool, args, "Note sans titre".into()).unwrap()
}

#[tokio::test]
async fn task_writes_commit_the_apps_plan_without_a_window() {
    let (_dir, store) = store();
    course(&store, "c");
    notes::upsert(&store, &note(json!({"id":"n","title":"Lecture"}))).unwrap();
    let run = |tool: &str, args: Value| write(tool, args).run(store.clone());

    let created = run(
        "create_task",
        json!({"title":"  Essay  ","courseId":"c","noteIds":["n"],
            "dueAt":"2026-10-05T10:00:00+02:00","recurrence":{"freq":"monthly"}}),
    )
    .await
    .unwrap();
    let id = created["id"].as_str().unwrap().to_owned();
    assert_eq!(id.len(), 12);
    assert_eq!(created["title"], "Essay");
    assert_eq!(created["dueAt"], "2026-10-05T08:00:00.000Z");
    assert_eq!(created["courseId"], "c");
    assert_eq!(created["status"], "todo");
    let linked = read(
        &store,
        Read::Tasks(serde_json::from_value(json!({"noteId":"n"})).unwrap()),
    )
    .await
    .unwrap();
    assert_eq!(ids(&linked), [id.as_str()]);

    // Details kept, both ends added, without resending them.
    run("update_task", json!({"taskId":id,"appendDetails":"one"}))
        .await
        .unwrap();
    let updated = run(
        "update_task",
        json!({"taskId":id,"prependDetails":"zero","appendDetails":"two","courseId":null}),
    )
    .await
    .unwrap();
    assert_eq!(updated["details"], "zero\n\none\n\ntwo");
    assert_eq!(updated["courseId"], Value::Null);

    let stale = run(
        "update_task",
        json!({"taskId":id,"baseUpdatedAt":"2020-01-01T00:00:00.000Z","title":"x"}),
    )
    .await
    .unwrap_err();
    assert_eq!(
        (&stale["code"], &stale["recoverable"]),
        (&json!("conflict"), &json!(true))
    );
    assert_eq!(
        stale["details"]["expectedUpdatedAt"],
        "2020-01-01T00:00:00.000Z"
    );
    assert_eq!(stale["details"]["actualUpdatedAt"], updated["updatedAt"]);

    // Trash is recoverable and takes the subtask with it.
    let sub = run("create_task", json!({"title":"Outline","parentId":id}))
        .await
        .unwrap();
    let trashed = run("update_task", json!({"taskId":id,"trashed":true}))
        .await
        .unwrap();
    assert!(trashed["trashedAt"].is_string());
    let sub_id = sub["id"].as_str().unwrap();
    let in_trash = crate::db::tasks::get(&store, sub_id).unwrap().unwrap();
    assert!(in_trash.trashed_at.is_some());
    let restored = run("update_task", json!({"taskId":id,"trashed":false}))
        .await
        .unwrap();
    assert_eq!(restored["trashedAt"], Value::Null);
    let nested = run("create_task", json!({"title":"Too deep","parentId":sub_id}))
        .await
        .unwrap_err();
    assert_eq!(nested["code"], "invalid_input");

    // A repeating task rolls forward instead of closing.
    let done = run("complete_task", json!({"taskId":id})).await.unwrap();
    assert_eq!(done["status"], "todo");
    // To the next fifth after today, at the same local time.
    let due = done["dueAt"].as_str().unwrap();
    assert!(due > "2026-11-01" && due.get(8..10) == Some("05"), "{due}");
    assert!(done["lastCompletedAt"].is_string());
    let missing = run("complete_task", json!({"taskId":"nope"}))
        .await
        .unwrap_err();
    assert_eq!(
        (&missing["code"], &missing["message"]),
        (&json!("not_found"), &json!("no task nope"))
    );

    let unlinked = run(
        "link_task_note",
        json!({"taskId":id,"noteId":"n","linked":false}),
    )
    .await
    .unwrap();
    assert_eq!(unlinked, json!([]));
    let relinked = run("link_task_note", json!({"taskId":id,"noteId":"n"}))
        .await
        .unwrap();
    assert_eq!(relinked, json!(["n"]));
    let no_note = run("link_task_note", json!({"taskId":id,"noteId":"x"}))
        .await
        .unwrap_err();
    assert_eq!(no_note["message"], "no note x");
    let refused = run("create_task", json!({"title":"  "})).await.unwrap_err();
    assert_eq!(refused["code"], "invalid_input");
}

#[test]
fn the_activity_log_target_is_read_as_the_webview_reads_it() {
    assert_eq!(
        request_target(&json!({"title":"Essay","noteIds":["n","m"]})),
        json!({"noteId":"n","title":"Essay"})
    );
    assert_eq!(
        request_target(&json!({"taskId":"t"})),
        json!({"noteId":null,"title":null})
    );
    assert_eq!(
        request_target(&json!({"moves":[{"noteId":"m"}]}))["noteId"],
        "m"
    );
}

#[test]
fn the_palette_and_namespaces_are_the_schemas() {
    let defaults = include_str!("../../../../src/lib/schema/defaults.ts");
    let palette = defaults.split("COURSE_COLORS = [").nth(1).unwrap();
    let palette: Vec<&str> = palette
        .split(']')
        .next()
        .unwrap()
        .split('\'')
        .skip(1)
        .step_by(2)
        .collect();
    assert_eq!(palette, super::filing::COURSE_COLORS);
    let schema = include_str!("../../../../src/lib/schema/schema.ts");
    let namespaces = schema.split("TAG_NAMESPACES = [").nth(1).unwrap();
    let namespaces: Vec<&str> = namespaces
        .split(']')
        .next()
        .unwrap()
        .split('\'')
        .skip(1)
        .step_by(2)
        .collect();
    assert_eq!(namespaces, super::filing::TAG_NAMESPACES);
}

#[tokio::test]
async fn organisation_writes_commit_without_a_window() {
    let (_dir, store) = store();
    course(&store, "c");
    for id in ["n1", "n2"] {
        notes::upsert(&store, &note(json!({"id":id,"title":id}))).unwrap();
    }
    let run = |tool: &str, args: Value| write(tool, args).run(store.clone());
    let base = |id: &str| notes::get(&store, id).unwrap().unwrap().updated_at;

    let created = run("create_course", json!({"name":"Calculus","professor":"Dr"}))
        .await
        .unwrap();
    assert_eq!(created["color"], super::filing::COURSE_COLORS[1]);
    assert_eq!(created["professor"], "Dr");
    assert_eq!(created["order"], 1);

    // A move may name the section the same call creates, by "new" or its name.
    let filed = run(
        "organize",
        json!({"createSection":{"courseId":"c","name":" Week 1 "},"moves":[
            {"noteId":"n1","baseUpdatedAt":base("n1"),"courseId":"c","sectionId":"week 1"},
            {"noteId":"n2","baseUpdatedAt":base("n2"),"courseId":"c","sectionId":null}]}),
    )
    .await
    .unwrap();
    let section = filed["createdSection"]["id"].as_str().unwrap();
    assert_eq!(filed["createdSection"]["name"], "Week 1");
    assert_eq!(filed["movedNotes"][0]["sectionId"], section);
    assert_eq!(filed["movedNotes"][1]["courseId"], "c");
    assert_eq!(filed["movedNotes"][1]["sectionId"], Value::Null);
    let snapshots = notes::list_snapshots(&store, "n1").unwrap();
    assert!(snapshots.iter().any(|snapshot| snapshot.cause == "agent"));

    let refused = |args: Value| run("organize", args);
    let error = refused(json!({"moves":[{"noteId":"n1","baseUpdatedAt":base("n1"),"courseId":"c","sectionId":"s9"}]}))
        .await
        .unwrap_err();
    assert!(error["message"]
        .as_str()
        .unwrap()
        .contains("use sectionId \"new\""));
    let error = refused(json!({"moves":[{"noteId":"n1","baseUpdatedAt":base("n1"),"courseId":null,"sectionId":section}]}))
        .await
        .unwrap_err();
    assert_eq!(error["message"], "a section requires a course");
    let error = refused(json!({"moves":[{"noteId":"n1","baseUpdatedAt":"2020-01-01T00:00:00.000Z","courseId":null,"sectionId":null}]}))
        .await
        .unwrap_err();
    assert_eq!(
        (&error["code"], &error["details"]["noteId"]),
        (&json!("conflict"), &json!("n1"))
    );
    let error = refused(json!({"createSection":{"courseId":"zz","name":"x"}}))
        .await
        .unwrap_err();
    assert_eq!(error["message"], "no course zz");

    // One note answers with the note; tags are made once and matched by case.
    let tagged = run(
        "manage_tags",
        json!({"noteId":"n1","baseUpdatedAt":base("n1"),"add":["topic:Limits","exam"]}),
    )
    .await
    .unwrap();
    assert_eq!(tagged["id"], "n1");
    assert_eq!(tagged["tagIds"].as_array().unwrap().len(), 2);
    let tags = organization::list_tags(&store).unwrap();
    let limits = tags.iter().find(|tag| tag.name == "Limits").unwrap();
    assert_eq!(limits.namespace.as_deref(), Some("topic"));
    let many = run(
        "manage_tags",
        json!({"notes":[{"noteId":"n1","baseUpdatedAt":base("n1")},{"noteId":"n2","baseUpdatedAt":base("n2")}],
            "add":["topic:limits"],"remove":[limits.id],
            "rename":[{"tagId":limits.id,"name":"topic:Limits and continuity","namespace":"topic"}]}),
    )
    .await
    .unwrap();
    assert_eq!(many, json!({"changed":2}));
    // Removal wins over an add naming the same tag, as in the handler.
    assert!(!notes::get(&store, "n2")
        .unwrap()
        .unwrap()
        .tag_ids
        .contains(&limits.id));
    let renamed = organization::list_tags(&store).unwrap();
    assert!(renamed
        .iter()
        .any(|tag| tag.id == limits.id && tag.name == "Limits and continuity"));
    let error = run(
        "manage_tags",
        json!({"noteId":"n1","baseUpdatedAt":base("n1"),"add":["bogus:x"]}),
    )
    .await
    .unwrap_err();
    assert_eq!(error["message"], "invalid tag input");
    let error = run(
        "manage_tags",
        json!({"rename":[{"tagId":"zz","name":"x","namespace":null}]}),
    )
    .await
    .unwrap_err();
    assert_eq!(error["message"], "no tag zz");
    let twice = json!({"noteId":"n1","baseUpdatedAt":base("n1")});
    let error = run("manage_tags", json!({"notes":[twice, twice],"add":["x"]}))
        .await
        .unwrap_err();
    assert_eq!(error["message"], "each note may appear only once");

    let archive = |archived: bool| json!({"notes":[{"noteId":"n1","baseUpdatedAt":base("n1")}],"archived":archived});
    let archived = run("archive_notes", archive(true)).await.unwrap();
    assert_eq!(archived, json!({"changed":1,"failed":[]}));
    assert!(notes::get(&store, "n1").unwrap().unwrap().archived);
    // Already archived: nothing written, no new revision.
    let before = base("n1");
    assert_eq!(
        run("archive_notes", archive(true)).await.unwrap()["changed"],
        0
    );
    assert_eq!(base("n1"), before);

    let pair = || json!({"notes":[{"noteId":"n2","baseUpdatedAt":base("n2")}]});
    assert_eq!(
        run("trash_notes", pair()).await.unwrap(),
        json!({"changed":1,"failed":[]})
    );
    assert!(notes::get(&store, "n2")
        .unwrap()
        .unwrap()
        .trashed_at
        .is_some());
    let error = run("trash_notes", pair()).await.unwrap_err();
    assert_eq!(error["message"], "a note is already in Trash");
    assert_eq!(run("restore_notes", pair()).await.unwrap()["changed"], 1);
    let error = run("restore_notes", pair()).await.unwrap_err();
    assert_eq!(error["message"], "a note is not in Trash");
    let error = run(
        "trash_notes",
        json!({"notes":[{"noteId":"gone","baseUpdatedAt":before}]}),
    )
    .await
    .unwrap_err();
    assert_eq!(
        (&error["code"], &error["message"]),
        (&json!("not_found"), &json!("no note gone"))
    );
}

#[tokio::test]
async fn note_writes_commit_natively_unless_the_editor_holds_the_text() {
    let (_dir, store) = store();
    course(&store, "c");
    notes::upsert(
        &store,
        &note(json!({"id":"n","title":"Limits","courseId":"c","doc":paragraph("first")})),
    )
    .unwrap();
    let run = |tool: &str, args: Value| write(tool, args).run(store.clone());
    let base = || notes::get(&store, "n").unwrap().unwrap().updated_at;
    let texts = |id: &str| -> Vec<String> {
        notes::get(&store, id).unwrap().unwrap().doc["content"]
            .as_array()
            .unwrap()
            .iter()
            .map(|block| {
                block["content"][0]["text"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned()
            })
            .collect()
    };

    let appended = run(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":base(),"appendMarkdown":"last","prependMarkdown":"top"}),
    )
    .await
    .unwrap();
    assert_eq!(appended["id"], "n");
    assert_eq!(texts("n"), ["top", "first", "last"]);
    let snapshots = notes::list_snapshots(&store, "n").unwrap();
    assert!(snapshots.iter().any(|snapshot| snapshot.cause == "agent"));

    run(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":base(),
            "patches":[{"index":1,"action":"replace","markdown":"middle"},{"index":0,"action":"remove"}]}),
    )
    .await
    .unwrap();
    assert_eq!(texts("n"), ["middle", "last"]);
    let error = run(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":base(),"patches":[{"index":9,"action":"insert","markdown":"x"}]}),
    )
    .await
    .unwrap_err();
    assert_eq!(error["message"], "block patch index 9 is outside the note");
    let error = run(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":"2020-01-01T00:00:00.000Z","markdown":"x"}),
    )
    .await
    .unwrap_err();
    assert_eq!(error["code"], "conflict");
    let error = run(
        "update_note",
        json!({"noteId":"gone","baseUpdatedAt":base(),"markdown":"x"}),
    )
    .await
    .unwrap_err();
    assert_eq!(error["message"], "no note gone");

    // An explicit null moves the note to the Inbox; it used to be dropped.
    let moved = run(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":base(),"courseId":null,"markdown":"# Whole"}),
    )
    .await
    .unwrap();
    assert_eq!(moved["courseId"], Value::Null);
    assert_eq!(moved["doc"]["content"][0]["type"], "heading");

    // The editor holds the note: its text goes to the window, its filing not.
    let lease = crate::mcp::bridge::Lease::default();
    *lease.lock().unwrap() = Some("n".into());
    let held = write(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":base(),"appendMarkdown":"x"}),
    )
    .run_leased(store.clone(), lease.clone())
    .await;
    assert!(held.is_none());
    let filed = write(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":base(),"archived":true}),
    )
    .run_leased(store.clone(), lease.clone())
    .await;
    assert_eq!(filed.unwrap().unwrap()["archived"], true);
    // A refused argument is answered whoever holds the note.
    let refused = write(
        "update_note",
        json!({"noteId":"n","baseUpdatedAt":"x","title":"t"}),
    )
    .run_leased(store.clone(), lease)
    .await;
    assert_eq!(refused.unwrap().unwrap_err()["code"], "invalid_input");

    let created = run(
        "create_note",
        json!({"title":"Fresh","markdown":"hello","courseId":"c","tags":["topic:limits"]}),
    )
    .await
    .unwrap();
    let fresh = created["id"].as_str().unwrap();
    assert_eq!(fresh.len(), 12);
    assert_eq!(created["courseId"], "c");
    assert_eq!(created["tagIds"].as_array().unwrap().len(), 1);
    assert_eq!(texts(fresh), ["hello"]);

    let copy = run(
        "create_note",
        json!({"copyFrom":{"noteId":fresh,"baseUpdatedAt":created["updatedAt"]},"prependMarkdown":"summary"}),
    )
    .await
    .unwrap();
    assert_eq!(copy["title"], "Fresh");
    assert_eq!(copy["tagIds"], created["tagIds"]);
    assert_eq!(texts(copy["id"].as_str().unwrap()), ["summary", "hello"]);
    let error = run(
        "create_note",
        json!({"copyFrom":{"noteId":fresh,"baseUpdatedAt":"2020-01-01T00:00:00.000Z"}}),
    )
    .await
    .unwrap_err();
    assert_eq!(error["message"], "the note changed after it was read");
}

#[test]
fn mention_rewrites_match_the_webview() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../src/lib/mcp/fixtures/mention-links.json"
    ))
    .unwrap();
    for case in cases {
        let mut doc = case["doc"].clone();
        let target = &case["target"];
        let linked = notabene_core::mentions::link_first_mention(
            &mut doc,
            target["id"].as_str().unwrap(),
            target["title"].as_str().unwrap(),
        );
        assert_eq!(linked, !case["result"].is_null());
        assert_eq!(
            doc,
            if linked {
                &case["result"]
            } else {
                &case["doc"]
            }
            .clone()
        );
    }
}

#[tokio::test]
async fn batch_writes_defer_any_held_source_and_check_all_revisions() {
    let (_dir, store) = store();
    let base = "2026-12-15T12:00:00.000Z";
    for (id, title) in [("a", ""), ("b", "Damping"), ("c", "Entropy")] {
        notes::upsert(
            &store,
            &note(json!({"id":id,"title":title,"doc":paragraph("damping and Entropy")})),
        )
        .unwrap();
    }
    let merge = json!({"notes":[{"noteId":"a","baseUpdatedAt":base},{"noteId":"b","baseUpdatedAt":base}],"sourceFate":"trash"});
    let link = |source: &str, target: &str| json!({"sourceId":source,"targetId":target,"baseUpdatedAt":base});
    let links = json!({"links":[link("a","b"),link("a","c"),link("b","c")]});
    let lease = crate::mcp::bridge::Lease::default();
    *lease.lock().unwrap() = Some("b".into());
    for (tool, args) in [
        ("merge_notes", merge.clone()),
        ("link_mentions", links.clone()),
    ] {
        assert!(write(tool, args.clone())
            .run_leased(store.clone(), lease.clone())
            .await
            .is_none());
        let mut stale = args;
        stale[if tool == "merge_notes" {
            "notes"
        } else {
            "links"
        }]
        .as_array_mut()
        .unwrap()
        .last_mut()
        .unwrap()["baseUpdatedAt"] = json!("2025-01-01T00:00:00Z");
        let err = write(tool, stale).run(store.clone()).await.unwrap_err();
        assert_eq!(err["code"], "conflict");
        assert_eq!(err["details"]["noteId"], "b");
        assert!(notes::list_snapshots(&store, "a").unwrap().is_empty());
    }
    let result = write("link_mentions", links)
        .run(store.clone())
        .await
        .unwrap();
    assert_eq!(result, json!({"linked":3,"notes":2,"skipped":[]}));
    for id in ["a", "b"] {
        let versions = notes::list_snapshots(&store, id).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].cause, "agent");
    }
    let get = |id: &str| notes::get(&store, id).unwrap().unwrap();
    assert_eq!(
        get("a").doc["content"][0]["content"][0]["attrs"]["label"],
        "damping"
    );
    let mut fresh = merge;
    fresh["notes"][0]["baseUpdatedAt"] = json!(get("a").updated_at);
    fresh["notes"][1]["baseUpdatedAt"] = json!(get("b").updated_at);
    let merged = write("merge_notes", fresh)
        .run(store.clone())
        .await
        .unwrap();
    assert_eq!(merged["title"], "Note sans titre");
    assert_eq!(
        merged["doc"]["content"][0]["content"][0]["text"],
        "Note sans titre"
    );
    assert_eq!(merged["doc"]["content"][3]["content"][0]["text"], "Damping");
    assert!(get("a").trashed_at.is_some() && get("b").trashed_at.is_some());
    let skipped = write(
        "link_mentions",
        json!({"links":[link("c","a"),link("b","c"),link("c","gone")]}),
    )
    .run(store.clone())
    .await
    .unwrap();
    assert_eq!(skipped["linked"], 0);
    assert_eq!(skipped["skipped"][0]["sourceId"], "b");
    assert_eq!(skipped["skipped"].as_array().unwrap().len(), 3);
    let self_link = write("link_mentions", json!({"links":[link("c","c")]}))
        .run(store.clone())
        .await
        .unwrap_err();
    assert_eq!(self_link["code"], "invalid_input");
}

/// Diagnostic only: this excludes MCP transport, window refresh and paint.
/// Run with cargo test native_note_write_latency -- --ignored --nocapture.
#[tokio::test]
#[ignore = "local timing, not a CI assertion"]
async fn native_note_write_latency() {
    let (_dir, store) = store();
    let mut doc = paragraph("Lecture");
    doc["content"]=json!((0..100).map(|i|json!({"type":"paragraph","content":[{"type":"text","text":format!("{} {i}", "lecture ".repeat(39).trim())}]})).collect::<Vec<_>>());
    let source = note(json!({"id":"n","title":"Lecture","doc":doc}));
    notes::upsert(&store, &source).unwrap();
    let mut base = json!(source.updated_at);
    let mut times = Vec::new();
    for i in 0..105 {
        let args = json!({"noteId":"n","baseUpdatedAt":base,"patches":[{"index":50,"action":"replace","markdown":format!("{} {i}", "revision ".repeat(39).trim())}]});
        let start = std::time::Instant::now();
        let result = write("update_note", args).run(store.clone()).await.unwrap();
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        assert_ne!(base, result["updatedAt"]);
        base = result["updatedAt"].clone();
        if i >= 5 {
            times.push(elapsed);
        }
    }
    times.sort_by(f64::total_cmp);
    eprintln!(
        "native update_note, 4000 words, 100 replacements: median {:.2} ms, p95 {:.2} ms",
        (times[49] + times[50]) / 2.,
        times[94]
    );
}

#[tokio::test]
async fn in_app_writes_keep_the_run_id_in_version_history() {
    let (_dir, store) = store();
    let original = note(json!({"id":"n","title":"Lecture","doc":paragraph("before")}));
    notes::upsert(&store, &original).unwrap();
    let edit = json!({"noteId":"n","baseUpdatedAt":original.updated_at,"appendMarkdown":"after"});
    Write::decode("update_note", edit, "Untitled".into())
        .unwrap()
        .commit(store.clone(), Default::default(), Some("run-42".into()))
        .await
        .unwrap()
        .unwrap();
    let snapshots = notes::list_snapshots(&store, "n").unwrap();
    assert!(snapshots
        .iter()
        .any(|s| s.cause == "agent" && s.run_id.as_deref() == Some("run-42")));
    assert!(Write::decode("purge_notes", json!({}), String::new()).is_err());
}

#[tokio::test]
async fn study_proposals_recheck_revisions_and_defer_only_the_held_edit() {
    use crate::mcp::bridge::Lease;
    let (_dir, store) = store();
    let original = note(json!({"id":"n","title":"Lecture","doc":paragraph("before")}));
    notes::upsert(&store, &original).unwrap();
    let target = json!({"noteId":"n","baseUpdatedAt":original.updated_at});
    let cards =
        Study::Cards(serde_json::from_value(json!({"noteIds":["n"],"target":target})).unwrap());
    let proposal = json!({"cards":1,"deckTitle":"Terms","blocks":[{"type":"horizontalRule"},paragraph("question")["content"][0]]});
    let lease = Lease::default();
    *lease.lock().unwrap() = Some("n".into());
    let held = cards
        .commit(
            store.clone(),
            lease.clone(),
            proposal.clone(),
            |edit| async move {
                assert_eq!(edit["noteId"], "n");
                assert_eq!(edit["doc"]["content"][2]["content"][0]["text"], "question");
                Ok(json!({"id":"n","updatedAt":"later","title":"Lecture"}))
            },
        )
        .await
        .ok()
        .unwrap();
    assert_eq!(held["cards"], 1);
    assert_eq!(notes::get(&store, "n").unwrap().unwrap().doc, original.doc);
    *lease.lock().unwrap() = None;
    let unexpected = |_| async { panic!("unexpected editor delegation") };
    let saved = cards
        .commit(store.clone(), lease.clone(), proposal.clone(), unexpected)
        .await
        .ok()
        .unwrap();
    assert_eq!(saved["noteId"], "n");
    assert_eq!(
        notes::get(&store, "n").unwrap().unwrap().doc["content"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert!(cards
        .commit(store.clone(), lease.clone(), proposal, unexpected)
        .await
        .is_err());
    let review = Study::Review(serde_json::from_value(json!({"noteId":"n"})).unwrap());
    assert!(review
        .commit(
            store.clone(),
            lease.clone(),
            json!({"written":true}),
            unexpected
        )
        .await
        .is_err());
    let summary = Study::Summary(serde_json::from_value(json!({"noteIds":["n"]})).unwrap());
    assert!(summary
        .commit(store.clone(), lease.clone(), json!({}), unexpected)
        .await
        .is_err());
    let created = summary
        .commit(
            store.clone(),
            lease,
            json!({"title":"Recap","doc":paragraph("summary")}),
            unexpected,
        )
        .await
        .ok()
        .unwrap();
    let recap = notes::get(&store, created["id"].as_str().unwrap())
        .unwrap()
        .unwrap();
    assert_eq!(recap.doc, paragraph("summary"));
    assert_eq!(recap.tag_ids.len(), 1);
}

/// Run alone with installed sentence models. Compare the
/// native tool with adding the search reader's supplements, without tuning
/// on held queries. The full library remains available as distractors.
#[tokio::test]
#[ignore = "requires installed macOS sentence models"]
async fn semantic_related_development() {
    use notabene_store::db::semantic;
    use std::{collections::HashSet, time::Instant};
    let (_dir, store, corpus) = corpus_store(false);
    let start = Instant::now();
    crate::semantic::index_fixture(&store);
    eprintln!("{} notes indexed in {:?}", corpus.len(), start.elapsed());
    let mut totals = [(0, 0); 2];
    let mut wanted = 0;
    let mut times = Vec::new();
    let mut queries = 0;
    for entry in corpus.iter().filter(|entry| entry["held"] == false) {
        let find = Read::Related(serde_json::from_value(json!({"noteId":entry["id"]})).unwrap());
        let result = find
            .run(Reader {
                similarity: true,
                ..reader(&store)
            })
            .await
            .unwrap();
        let labels = entry["related"].as_array().unwrap();
        wanted += labels.len();
        let mut ids: HashSet<_> = result["related"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["noteId"].as_str().unwrap().to_owned())
            .collect();
        let query = serde_json::from_value(json!({"scope":"live","text":
            notabene_core::related::excerpt(entry["title"].as_str().unwrap(), &entry["doc"])
        }))
        .unwrap();
        queries += 1;
        let start = Instant::now();
        if let Some((model, vector)) = crate::semantic::query_vector(&query) {
            let hits = semantic::search(&store, &query, model, &vector).unwrap();
            times.push(start.elapsed());
            ids.extend(
                hits.into_iter()
                    .filter(|hit| hit.id != entry["id"])
                    .map(|hit| hit.id),
            );
        }
        let base = result["related"].as_array().unwrap();
        totals[0].0 += base.len();
        totals[0].1 += base
            .iter()
            .filter(|row| labels.contains(&row["noteId"]))
            .count();
        totals[1].0 += ids.len();
        totals[1].1 += labels
            .iter()
            .filter(|id| ids.contains(id.as_str().unwrap()))
            .count();
    }
    assert!(!times.is_empty() && wanted > 0);
    times.sort();
    eprintln!(
        "{} / {queries} embedded, query + SQLite median {:?}, p95 {:?}",
        times.len(),
        times[times.len() / 2],
        times[(times.len() * 95).div_ceil(100) - 1]
    );
    for (name, (shown, right)) in ["native", "supplemented"].into_iter().zip(totals) {
        eprintln!("{name}: {right} correct, {shown} shown, {wanted} wanted");
    }
}

/// Inspector results only. Keep explicit links and mentions out of the
/// numerator, just as the Links tab does. Never tune against this split.
#[tokio::test]
#[ignore = "requires installed macOS sentence models"]
async fn semantic_inspector_held() {
    let (_dir, store, corpus) = corpus_store(false);
    let (_, indexed) = crate::semantic::index_fixture(&store);
    assert!(indexed > 0);
    let (mut shown, mut right, mut wanted) = (0, 0, 0);
    for entry in corpus.iter().filter(|entry| entry["held"] == true) {
        let read = crate::db::related::read(&store, entry["id"].as_str().unwrap())
            .unwrap()
            .unwrap();
        let scores = if read.related.len() > 1 {
            Some(
                crate::commands::score_related(store.clone(), read.excerpts.clone())
                    .await
                    .unwrap(),
            )
        } else {
            None
        };
        let (_, suggestions) = read.finish(scores.as_deref());
        let labels = entry["related"].as_array().unwrap();
        shown += suggestions.len();
        right += suggestions
            .iter()
            .filter(|row| labels.contains(&json!(row.note_id)))
            .count();
        wanted += labels.len();
    }
    eprintln!("held inspector: {right} correct, {shown} shown, {wanted} wanted");
    assert!(wanted > 0 && right * 10 >= wanted * 9 && right * 10 >= shown * 8);
}

/// Conceptual search probes drawn only from the development split. Report
/// retrieval separately from the model's decision to invoke the tool.
#[test]
#[ignore = "requires installed macOS sentence models"]
fn semantic_search_development() {
    let (_dir, store, _) = corpus_store(false);
    crate::semantic::index_fixture(&store);
    let probes = [
        (
            "How do plants convert sunlight into chemical energy",
            "photosynthesis",
        ),
        (
            "Why does demand for medicine change so little when prices rise",
            "elasticity",
        ),
        (
            "How can government spending reduce unemployment in a recession",
            "keynes",
        ),
        (
            "What happens to chromosomes during cell division",
            "mitosis",
        ),
        (
            "How do mitochondria produce energy from glucose",
            "respiration",
        ),
    ];
    let (mut lexical, mut hybrid) = (0, 0);
    let mut unrelated = 0;
    for query in [
        "the role of enzymes in digestion",
        "The history of jazz in New Orleans",
        "solar system planets and moons",
    ] {
        let hits = notes::query_hybrid(&store, query, 8, crate::semantic::query_vector).unwrap();
        unrelated += hits
            .iter()
            .filter(|row| row.semantic_block.is_some())
            .count();
    }
    eprintln!("supplements on three unrelated controls: {unrelated}");
    for (query, id) in probes {
        let text = notes::query_text(&store, query, 8).unwrap();
        let both = notes::query_hybrid(&store, query, 8, crate::semantic::query_vector).unwrap();
        assert_eq!(
            text.iter().map(|n| &n.id).collect::<Vec<_>>(),
            both.iter()
                .take(text.len())
                .map(|n| &n.id)
                .collect::<Vec<_>>()
        );
        lexical += usize::from(text.iter().any(|row| row.id == id));
        hybrid += usize::from(both.iter().any(|row| row.id == id));
    }
    eprintln!(
        "development target in top 8: text {lexical}/{}, hybrid {hybrid}/{}",
        probes.len(),
        probes.len()
    );
}
