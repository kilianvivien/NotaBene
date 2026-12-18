//! Backup envelope migrations, before the schema validates the result.
//! Only fill absent fields. An invalid existing value must still fail validation.
use serde_json::{json, Value};

pub const SCHEMA_VERSION: i64 = 13;

fn defaults(input: &mut Value, table: &str, fields: Value) {
    if let Some(rows) = input[table].as_array_mut() {
        for row in rows.iter_mut().filter_map(Value::as_object_mut) {
            for (key, value) in fields.as_object().unwrap() {
                row.entry(key).or_insert_with(|| value.clone());
            }
        }
    }
}

pub fn migrate(mut input: Value) -> Result<Value, String> {
    let version = input["schemaVersion"]
        .as_i64()
        .filter(|v| *v > 0)
        .ok_or("missing or invalid schemaVersion")?;
    if version > SCHEMA_VERSION {
        return Err(format!("library was written by a newer NotaBene (schema v{version}, this build understands v{SCHEMA_VERSION})"));
    }
    for from in version..SCHEMA_VERSION {
        match from {
            1 | 11 | 12 => {} // Derived SQLite indexes only.
            2 => defaults(&mut input, "tags", json!({"color":"#9b5c2f"})),
            3 => defaults(&mut input, "snapshots", json!({"runId":null})),
            4 => defaults(&mut input, "attachments", json!({"annotations":[]})),
            5 => {
                for field in ["tasks", "taskNoteLinks"] {
                    input
                        .as_object_mut()
                        .unwrap()
                        .entry(field)
                        .or_insert(json!([]));
                }
            }
            6 => defaults(
                &mut input,
                "attachments",
                json!({"url":null,"fetchedAt":null}),
            ),
            7 => {
                input
                    .as_object_mut()
                    .unwrap()
                    .entry("courseTerms")
                    .or_insert(json!([]));
            }
            8 => {
                defaults(
                    &mut input,
                    "notes",
                    json!({"importKey":null,"importedAt":null}),
                );
                defaults(&mut input, "tasks", json!({"importKey":null}));
            }
            9 => {
                defaults(
                    &mut input,
                    "courses",
                    json!({"meetings":[],"lectureRecording":"ask","lectureNotify":false}),
                );
                defaults(&mut input, "notes", json!({"lectureKey":null}));
            }
            10 => defaults(
                &mut input,
                "attachments",
                json!({"importedAnnotationKeys":[]}),
            ),
            _ => return Err(format!("no migration from schema v{from}")),
        }
        input["schemaVersion"] = json!(from + 1);
    }
    Ok(input)
}
