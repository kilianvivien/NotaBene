//! Editor batches address the saved tree, never the last journal entry.
//! Paths are child indexes and text ranges use JavaScript UTF-16 offsets.
use super::{recovery::JournalEntry, EditPlan, History, NoteEdit, NotePatch};
use crate::{doc::NoteDoc, library::Note, unicode::utf16_len};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub enum DocumentStep {
    Text {
        path: Vec<usize>,
        from: usize,
        to: usize,
        insert: String,
    },
    Content {
        path: Vec<usize>,
        from: usize,
        to: usize,
        #[cfg_attr(feature = "bindings", ts(type = "unknown[]"))]
        insert: Vec<Value>,
    },
    Attrs {
        path: Vec<usize>,
        #[cfg_attr(feature = "bindings", ts(type = "Record<string, unknown> | null"))]
        attrs: Option<serde_json::Map<String, Value>>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct EditorChange {
    pub note_id: String,
    pub base_updated_at: String,
    pub title: Option<String>,
    pub steps: Vec<DocumentStep>,
    // Each intermediate state is relative to the same durable base.
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub checkpoints: Option<Vec<EditorCheckpoint>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct EditorCheckpoint {
    pub title: Option<String>,
    pub steps: Vec<DocumentStep>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
pub struct EditorReceipt {
    pub updated_at: String,
    // Apply this splice to the previous revision's searchable text.
    pub from: usize,
    pub to: usize,
    pub insert: String,
}

impl EditorReceipt {
    fn new(before: &str, after: &str, updated_at: String) -> Self {
        let prefix: usize = before
            .chars()
            .zip(after.chars())
            .take_while(|(a, b)| a == b)
            .map(|(c, _)| c.len_utf8())
            .sum();
        let suffix: usize = before[prefix..]
            .chars()
            .rev()
            .zip(after[prefix..].chars().rev())
            .take_while(|(a, b)| a == b)
            .map(|(c, _)| c.len_utf8())
            .sum();
        let from = utf16_len(&before[..prefix]);
        Self {
            updated_at,
            from,
            to: from + utf16_len(&before[prefix..before.len() - suffix]),
            insert: after[prefix..after.len() - suffix].into(),
        }
    }
}

fn target<'a>(mut node: &'a mut Value, path: &[usize]) -> Result<&'a mut Value, String> {
    for &index in path {
        node = node
            .get_mut("content")
            .and_then(|v| v.get_mut(index))
            .ok_or("invalid step path")?;
    }
    Ok(node)
}

// Offsets inside a surrogate pair must fail, never round down.
fn boundary(text: &str, units: usize) -> Result<usize, String> {
    let mut remaining = units;
    for (at, c) in text.char_indices() {
        if remaining == 0 {
            return Ok(at);
        }
        remaining = remaining
            .checked_sub(c.len_utf16())
            .ok_or("split surrogate pair")?;
    }
    if remaining == 0 {
        Ok(text.len())
    } else {
        Err("text offset out of range".into())
    }
}

impl DocumentStep {
    fn apply(self, doc: &mut Value) -> Result<(), String> {
        match self {
            Self::Text {
                path,
                from,
                to,
                insert,
            } => {
                let node = target(doc, &path)?;
                if node["type"] != "text" || from > to {
                    return Err("invalid text step".into());
                }
                let Some(Value::String(text)) = node.get_mut("text") else {
                    return Err("missing text".into());
                };
                let start = boundary(text, from)?;
                let end = start + boundary(&text[start..], to - from)?;
                text.replace_range(start..end, &insert);
            }
            Self::Content {
                path,
                from,
                to,
                insert,
            } => {
                let node = target(doc, &path)?;
                let children = node
                    .get_mut("content")
                    .and_then(Value::as_array_mut)
                    .ok_or("missing child list")?;
                if from > to || to > children.len() {
                    return Err("invalid child range".into());
                }
                children.splice(from..to, insert);
            }
            Self::Attrs { path, attrs } => {
                let node = target(doc, &path)?.as_object_mut().ok_or("invalid node")?;
                if let Some(attrs) = attrs {
                    node.insert("attrs".into(), Value::Object(attrs));
                } else {
                    node.remove("attrs");
                }
            }
        }
        Ok(())
    }
}

impl EditorChange {
    fn apply(self, mut current: Note) -> Result<Option<Note>, String> {
        if self.note_id != current.id || self.base_updated_at != current.updated_at {
            return Ok(None);
        }
        if let Some(title) = self.title {
            current.title = title;
        }
        for step in self.steps {
            step.apply(&mut current.doc)?;
        }
        Ok(Some(current))
    }

    pub fn journal(self, current: Note, now: &str) -> Result<Option<JournalEntry>, String> {
        let Some(note) = self.apply(current)? else {
            return Ok(None);
        };
        NoteDoc::from_value(note.doc.clone()).map_err(|e| e.to_string())?;
        Ok(Some(JournalEntry {
            note_id: note.id,
            title: note.title,
            doc: note.doc,
            written_at: super::next_revision(&note.updated_at, now)?,
        }))
    }

    pub fn save(
        mut self,
        history: &mut super::undo::UndoHistory,
        current: Note,
        cause: Option<String>,
        now: &str,
    ) -> Result<Option<(EditPlan, EditorReceipt)>, String> {
        let checkpoints = self.checkpoints.take().unwrap_or_default();
        let Some(mut note) = self.apply(current.clone())? else {
            return Ok(None);
        };
        if !matches!(cause.as_deref(), None | Some("auto" | "session")) {
            return Err("invalid editor snapshot cause".into());
        }
        let before = std::mem::take(&mut note.plain_text);
        let edit = NoteEdit {
            note_id: note.id.clone(),
            base_updated_at: note.updated_at.clone(),
            patch: NotePatch {
                doc: Some(note.doc.take()),
                ..Default::default()
            },
            history: History::Editor { cause },
            run_id: None,
        };
        let Some(plan) = edit.plan(note, now)? else {
            return Ok(None);
        };
        let receipt =
            EditorReceipt::new(&before, &plan.note.plain_text, plan.note.updated_at.clone());
        // Validate the entire batch before publishing any history. Only the
        // final state is persisted, indexed and acknowledged to the editor.
        if checkpoints.is_empty() {
            history.record(&current, &plan.note, None);
            return Ok(Some((plan, receipt)));
        }
        let mut staged = history.clone();
        staged.record(&current, &plan.note, None);
        for checkpoint in checkpoints {
            let mut intermediate = current.clone();
            if let Some(title) = checkpoint.title {
                intermediate.title = title;
            }
            for step in checkpoint.steps {
                step.apply(&mut intermediate.doc)?;
            }
            NoteDoc::from_value(intermediate.doc.clone()).map_err(|e| e.to_string())?;
            staged.checkpoint(&intermediate);
        }
        *history = staged;
        Ok(Some((plan, receipt)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn text_steps_and_receipts_keep_utf16_boundaries() {
        let mut doc = json!({"type":"doc","content":[{"type":"text","text":"🦊🙂fin"}]});
        let step = |from, to| DocumentStep::Text {
            path: vec![0],
            from,
            to,
            insert: "é".into(),
        };
        for (start, end) in [(1, 2), (2, 3), (4, 2), (0, 99)] {
            assert!(step(start, end).apply(&mut doc).is_err());
        }
        step(2, 4).apply(&mut doc).unwrap();
        assert_eq!(doc["content"][0]["text"], "🦊éfin");
        let delta = EditorReceipt::new("🦊🙂fin", "🦊éfin", "now".into());
        assert_eq!((delta.from, delta.to, delta.insert.as_str()), (2, 4, "é"));
    }
}
