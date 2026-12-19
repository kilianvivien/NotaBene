//! Attachment construction and the PDF backfill state machine. Bytes and
//! extraction stay with the host. A copy shares the immutable source asset.
use crate::library::Attachment;
use std::collections::VecDeque;

pub fn attach(
    id: String,
    note_id: String,
    asset_id: String,
    name: String,
    created_at: String,
    source: Option<Attachment>,
) -> Attachment {
    match source {
        Some(original) => Attachment {
            id,
            note_id,
            created_at,
            ..original
        },
        None => Attachment {
            id,
            note_id,
            asset_id,
            name,
            created_at,
            annotations: Vec::new(),
            url: None,
            fetched_at: None,
            imported_annotation_keys: Vec::new(),
        },
    }
}

#[derive(Default)]
pub struct Backfill {
    active: bool,
    requested: bool,
    pending: VecDeque<(String, String)>,
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Step {
    List,
    Index {
        id: String,
        asset: String,
        delay: u32,
    },
    Idle,
}

impl Backfill {
    /// Only the first caller pumps the queue. An attachment arriving during
    /// extraction requests one more scan when the current batch finishes.
    pub fn request(&mut self) -> bool {
        self.requested = true;
        !std::mem::replace(&mut self.active, true)
    }
    pub fn advance(&mut self, rows: Vec<(String, String)>) -> Step {
        self.pending.extend(rows);
        if let Some((id, asset)) = self.pending.pop_front() {
            Step::Index {
                id,
                asset,
                delay: 32,
            }
        } else if std::mem::take(&mut self.requested) {
            Step::List
        } else {
            self.active = false;
            Step::Idle
        }
    }
}

#[test]
fn requests_during_backfill_coalesce() {
    let mut queue = Backfill::default();
    assert!(queue.request());
    assert_eq!(queue.advance(vec![]), Step::List);
    assert!(matches!(
        queue.advance(vec![("a".into(), "1".into())]),
        Step::Index { .. }
    ));
    assert!(!queue.request());
    assert!(!queue.request());
    assert_eq!(queue.advance(vec![]), Step::List);
    assert_eq!(queue.advance(vec![]), Step::Idle);
    assert!(queue.request());
}
