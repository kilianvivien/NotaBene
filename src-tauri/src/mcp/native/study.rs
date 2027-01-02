//! Study tools use the student's configured provider and the same validated
//! proposal renderers as the UI. Never hold a SQLite or editor lock while a
//! model runs. Only the original request can designate a write target.
use super::{
    arguments::{Issues, Min},
    filing,
    task_writes::invalid,
    Write,
};
use crate::{
    db::Store,
    mcp::{
        bridge::{BridgeCallError, ClientInfo, McpBridge},
        tools::{
            DefineParams, GenerateFlashcardsParams, ReviewLectureParams, SynthesizeNotesParams,
            VisualizeNoteParams,
        },
    },
};
use notabene_core::unicode::{is_js_whitespace, js_trim};
use serde_json::{json, Value};
use std::time::Duration;

pub(crate) enum Study {
    Define(DefineParams),
    Cards(GenerateFlashcardsParams),
    Summary(SynthesizeNotesParams),
    Visual(VisualizeNoteParams),
    Review(ReviewLectureParams),
}

fn sources(issues: &mut Issues, ids: &[String]) {
    if issues.items_between(json!(["noteIds"]), ids.len(), 1, 10) {
        for (i, id) in ids.iter().enumerate() {
            issues.length(json!(["noteIds", i]), id, 1, None);
        }
    }
}

impl Study {
    pub fn decode(method: &str, args: Value) -> Result<Self, String> {
        let decoded = match method {
            "define" => serde_json::from_value(args).map(Self::Define),
            "generate_flashcards" => serde_json::from_value(args).map(Self::Cards),
            "synthesize_notes" => serde_json::from_value(args).map(Self::Summary),
            "visualize_note" => serde_json::from_value(args).map(Self::Visual),
            "review_lecture" => serde_json::from_value(args).map(Self::Review),
            _ => return Err("Expected a study tool".into()),
        };
        decoded.map_err(|error| error.to_string())
    }

    pub fn method(&self) -> &'static str {
        match self {
            Self::Define(_) => "define",
            Self::Cards(_) => "generate_flashcards",
            Self::Summary(_) => "synthesize_notes",
            Self::Visual(_) => "visualize_note",
            Self::Review(_) => "review_lecture",
        }
    }

    pub fn parse(&self) -> Result<Value, Value> {
        let mut issues = Issues::default();
        let value = match self {
            Self::Define(p) => {
                let term = js_trim(&p.term);
                let context = p.context.as_deref().unwrap_or_default();
                let title = p.note_title.as_deref().unwrap_or_default();
                issues.length(json!(["term"]), term, 1, Some(120));
                issues.length(json!(["context"]), context, 0, Some(20000));
                issues.length(json!(["noteTitle"]), title, 0, Some(300));
                json!({"term":term,"context":context,"noteTitle":title})
            }
            Self::Cards(p) => {
                sources(&mut issues, &p.note_ids);
                let style = p.style.as_deref().unwrap_or("mixed");
                issues.choice(json!(["style"]), style, &["basic", "cloze", "mixed"]);
                let count = p.count.unwrap_or(12);
                issues.number(json!(["count"]), count.into(), Min::AtLeast(1), Some(40));
                issues.length(json!(["target", "noteId"]), &p.target.note_id, 1, None);
                issues.utc_datetime_at(
                    json!(["target", "baseUpdatedAt"]),
                    &p.target.base_updated_at,
                );
                json!({"noteIds":p.note_ids,"style":style,"count":count,"target":p.target})
            }
            Self::Summary(p) => {
                sources(&mut issues, &p.note_ids);
                let mut out = json!(p);
                if let Some(title) = &p.title {
                    let title = js_trim(title);
                    issues.length(json!(["title"]), title, 1, Some(500));
                    out["title"] = json!(title);
                }
                let style = p.style.as_deref().unwrap_or("summary");
                issues.choice(
                    json!(["style"]),
                    style,
                    &["summary", "revision", "outline", "qa", "glossary", "custom"],
                );
                out["style"] = json!(style);
                if let Some(text) = &p.instructions {
                    issues.length(json!(["instructions"]), text, 0, Some(2000));
                }
                out
            }
            Self::Visual(p) => {
                issues.non_empty("noteId", &p.note_id);
                issues.utc_datetime_at(json!(["baseUpdatedAt"]), &p.base_updated_at);
                let kind = p.kind.as_deref().unwrap_or("mindmap");
                issues.choice(json!(["kind"]), kind, &["mindmap", "diagram"]);
                issues.non_empty_if_present("imageAssetId", p.image_asset_id.as_deref());
                let n = p.image_occurrence.unwrap_or(0);
                issues.number(
                    json!(["imageOccurrence"]),
                    n.try_into().unwrap_or(i64::MAX),
                    Min::AtLeast(0),
                    Some(1000),
                );
                let placement = p.placement.as_deref().unwrap_or("after");
                issues.choice(json!(["placement"]), placement, &["after", "replace"]);
                let mut out = json!(p);
                out["kind"] = json!(kind);
                out["placement"] = json!(placement);
                out["imageOccurrence"] = json!(n);
                out
            }
            Self::Review(p) => {
                issues.non_empty("noteId", &p.note_id);
                issues.non_empty_if_present("attachmentId", p.attachment_id.as_deref());
                if let Some(kinds) = &p.kinds {
                    if issues.items_between(json!(["kinds"]), kinds.len(), 1, 3) {
                        issues.each_one_of("kinds", Some(kinds), &["missed", "stressed", "task"]);
                    }
                }
                json!(p)
            }
        };
        issues.finish()?;
        Ok(value)
    }

    fn target(&self) -> Option<(String, String)> {
        match self {
            Self::Cards(p) => Some((p.target.note_id.clone(), p.target.base_updated_at.clone())),
            Self::Visual(p) => Some((p.note_id.clone(), p.base_updated_at.clone())),
            _ => None,
        }
    }

    pub async fn run(
        &self,
        store: Store,
        bridge: &McpBridge,
        client: Option<ClientInfo>,
        args: Value,
        timeout: Duration,
    ) -> Result<Value, BridgeCallError> {
        use BridgeCallError::Tool;
        if let Self::Define(p) = self {
            if p.term
                .split(is_js_whitespace)
                .filter(|s| !s.is_empty())
                .count()
                > 8
            {
                return Err(Tool(invalid("that is a passage, not a term".into())));
            }
        }
        if let Self::Summary(p) = self {
            if p.style.as_deref() == Some("custom")
                && js_trim(p.instructions.as_deref().unwrap_or_default()).is_empty()
            {
                return Err(Tool(invalid(
                    "the custom style requires instructions".into(),
                )));
            }
        }
        if let Some(target) = self.target() {
            bridge.flush_editor(&target.0).await;
            let db = store.clone();
            tokio::task::spawn_blocking(move || filing::checked(&db, &[target], false).map(|_| ()))
                .await
                .map_err(|e| BridgeCallError::Emit(e.to_string()))?
                .map_err(Tool)?;
        }
        let proposal = bridge
            .call(
                "study_propose",
                json!({"tool":self.method(),"args":args}),
                None,
                timeout,
            )
            .await?;
        self.commit(store, bridge.lease(), proposal, |edit| {
            bridge.call("study_apply", edit, client, Duration::from_secs(120))
        })
        .await
    }

    pub(super) async fn commit<F>(
        &self,
        store: Store,
        lease: crate::mcp::bridge::Lease,
        proposal: Value,
        apply: impl FnOnce(Value) -> F,
    ) -> Result<Value, BridgeCallError>
    where
        F: std::future::Future<Output = Result<Value, BridgeCallError>>,
    {
        use BridgeCallError::Tool;
        let Some((id, base)) = self.target() else {
            return match self {
                Self::Define(_) => Ok(proposal),
                Self::Review(_) if proposal["written"] == false => Ok(proposal),
                Self::Summary(_)
                    if proposal["title"].is_string()
                        && proposal["doc"]["type"] == "doc"
                        && proposal["doc"]["content"]
                            .as_array()
                            .is_some_and(|blocks| !blocks.is_empty()) =>
                {
                    let input = json!({"title":proposal["title"],"doc":proposal["doc"],"tags":["type:summary"],"courseId":proposal["courseId"],"sectionId":proposal["sectionId"]});
                    let write = Write::CreateNote(
                        serde_json::from_value(input).map_err(|_| Tool(bad_proposal()))?,
                    );
                    write
                        .run_leased(store, lease)
                        .await
                        .ok_or_else(|| Tool(bad_proposal()))?
                        .map_err(Tool)
                }
                _ => Err(Tool(bad_proposal())),
            };
        };
        let db = store.clone();
        let pair = (id.clone(), base.clone());
        let mut note = tokio::task::spawn_blocking(move || filing::checked(&db, &[pair], false))
            .await
            .map_err(|e| BridgeCallError::Emit(e.to_string()))?
            .map_err(Tool)?
            .pop()
            .ok_or_else(|| Tool(bad_proposal()))?;
        self.apply_blocks(&mut note.doc, &proposal).map_err(Tool)?;
        let edit = json!({"noteId":id,"baseUpdatedAt":base,"doc":note.doc});
        let write = Write::UpdateNote(
            serde_json::from_value(edit.clone()).map_err(|_| Tool(bad_proposal()))?,
        );
        let mut saved = match write.run_leased(store, lease).await {
            Some(result) => result.map_err(Tool)?,
            None => apply(edit).await?,
        };
        if matches!(self, Self::Cards(_)) {
            return Ok(
                json!({"noteId":saved["id"],"title":saved["title"],"updatedAt":saved["updatedAt"],"deckTitle":proposal["deckTitle"],"cards":proposal["cards"]}),
            );
        }
        if let Some(warnings) = proposal.get("imageDrawingWarnings") {
            saved["imageDrawingWarnings"] = warnings.clone();
        }
        Ok(saved)
    }

    fn apply_blocks(&self, doc: &mut Value, proposal: &Value) -> Result<(), Value> {
        let blocks = proposal["blocks"]
            .as_array()
            .filter(|v| !v.is_empty())
            .ok_or_else(bad_proposal)?;
        let content = doc["content"].as_array_mut().ok_or_else(bad_proposal)?;
        match self {
            Self::Cards(_)
                if proposal["cards"].as_u64().is_some_and(|n| n > 0)
                    && blocks[0]["type"] == "horizontalRule" =>
            {
                content.extend_from_slice(blocks)
            }
            Self::Visual(p) if blocks.len() == 1 => {
                let expected = if p.image_asset_id.is_some() || p.kind.as_deref() == Some("diagram")
                {
                    "drawing"
                } else {
                    "mindMap"
                };
                if blocks[0]["type"] != expected {
                    return Err(bad_proposal());
                }
                if let Some(asset) = &p.image_asset_id {
                    let mut occurrence = p.image_occurrence.unwrap_or_default();
                    if !place(
                        content,
                        asset,
                        &mut occurrence,
                        p.placement.as_deref() == Some("replace"),
                        &blocks[0],
                    ) {
                        return Err(super::not_found("Image not found".into()));
                    }
                } else {
                    content.push(blocks[0].clone());
                }
            }
            _ => return Err(bad_proposal()),
        }
        Ok(())
    }
}

fn bad_proposal() -> Value {
    super::failure("internal_error", "Invalid study proposal")
}

fn place(
    nodes: &mut Vec<Value>,
    asset: &str,
    occurrence: &mut usize,
    replace: bool,
    block: &Value,
) -> bool {
    for i in 0..nodes.len() {
        if nodes[i]["type"] == "image" && nodes[i]["attrs"]["assetId"] == asset {
            if *occurrence == 0 {
                if replace {
                    nodes[i] = block.clone();
                } else {
                    nodes.insert(i + 1, block.clone());
                }
                return true;
            }
            *occurrence -= 1;
        }
        if let Some(children) = nodes[i].get_mut("content").and_then(Value::as_array_mut) {
            if place(children, asset, occurrence, replace, block) {
                return true;
            }
        }
    }
    false
}
