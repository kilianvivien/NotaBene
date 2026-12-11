//! A transcript from engine windows to note paragraphs (plan §10.3).
//!
//! Three steps, each the one rule both sides of the bridge need:
//!
//! * **Stitching** puts per-window transcripts on the lecture's clock.
//!   Windows overlap by a few seconds so a word cut at a boundary is heard
//!   whole by one of them. Both windows then transcribe the overlap, and the
//!   midpoint rule decides who keeps it: window *k* keeps what starts before
//!   the overlap's midpoint, window *k+1* what starts at or after it. The unit
//!   is a word where the engine has words, a segment where it has only
//!   segments. Segments are coarser, and two windows can cut the overlap
//!   differently, so a segment-only engine gets one more rule: a segment that
//!   ends inside what an earlier window already covered is a repeat and is
//!   dropped. One that runs past it is kept even if it repeats a few words —
//!   a duplicated phrase is better than a lost one.
//! * **Paragraphing** ends a paragraph where a sentence ends *and* the speaker
//!   paused, or where a sentence ends after about thirty seconds of speech — a
//!   lecturer who never pauses still gets paragraphs. A long enough gap ends
//!   one regardless, and a hard ceiling stops a transcript without punctuation
//!   from becoming one wall. Each paragraph starts at its first unit's time,
//!   which becomes its anchor.
//! * **Blocks** turn paragraphs into note content. Each paragraph carries the
//!   same `audioAnchor` a block typed during the lecture does, so the player
//!   plays the lecture from any paragraph with no code of its own. Words the
//!   engine was unsure of are highlighted for review — only where it reported
//!   a real confidence; a missing one is never read as a low one.
//!
//! Times are seconds as `f64`, computed with the same operations in the same
//! order as the TypeScript did, so the lecture clock comes out identical to
//! the last bit. The input is what `src/lib/schema/transcript.ts` already
//! accepted; this module validates nothing of its own.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::unicode::js_trim;

/// One word as an engine heard it. `confidence` is `None` where the engine
/// has none, and is written back as `null`, never left out.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptWord {
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub confidence: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptSegment {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default)]
    pub words: Vec<TranscriptWord>,
}

/// A slice of the lecture sent to an engine, in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrWindow {
    pub index: f64,
    pub start_ms: f64,
    pub end_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WindowTranscript {
    pub window: AsrWindow,
    /// Times relative to the window's start, as the engine returned them.
    pub segments: Vec<TranscriptSegment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptParagraph {
    pub start_ms: f64,
    pub end_ms: f64,
    /// Words where the engine had them; one pseudo-word per segment where it
    /// did not, with no confidence.
    pub words: Vec<TranscriptWord>,
}

/// How far past covered ground a segment may end and still be a repeat.
const REPEAT_TOLERANCE_S: f64 = 0.5;

pub const PARAGRAPH_PAUSE_MS: f64 = 2_000.0;
pub const PARAGRAPH_TARGET_MS: f64 = 30_000.0;
const PARAGRAPH_CEILING_MS: f64 = 45_000.0;
const LONG_GAP_MS: f64 = 6_000.0;

/// Below this, a word is worth a second listen. Apple's recogniser scores a
/// clean word in the high 0.9s and a misheard one well under 0.5.
pub const REVIEW_CONFIDENCE: f64 = 0.5;

/// `Math.round`: halves go up, not away from zero.
fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn shift_word(word: &TranscriptWord, offset: f64) -> TranscriptWord {
    TranscriptWord {
        start: word.start + offset,
        end: word.end + offset,
        ..word.clone()
    }
}

/// A segment rebuilt from the words it kept. `None` when it kept none.
fn keep_words(segment: TranscriptSegment, keep: impl Fn(f64) -> bool) -> Option<TranscriptSegment> {
    if segment.words.is_empty() {
        return keep(segment.start).then_some(segment);
    }
    let total = segment.words.len();
    let words: Vec<TranscriptWord> = segment
        .words
        .iter()
        .filter(|word| keep(word.start))
        .cloned()
        .collect();
    if words.is_empty() {
        return None;
    }
    if words.len() == total {
        return Some(segment);
    }
    Some(TranscriptSegment {
        start: words[0].start,
        end: words[words.len() - 1].end,
        text: words
            .iter()
            .map(|word| word.text.as_str())
            .collect::<Vec<_>>()
            .join(" "),
        words,
    })
}

pub fn stitch_windows(windows: &[WindowTranscript]) -> Vec<TranscriptSegment> {
    let mut ordered: Vec<&WindowTranscript> = windows.iter().collect();
    // Stable, like `Array.prototype.sort`.
    ordered.sort_by(|left, right| {
        left.window
            .index
            .partial_cmp(&right.window.index)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut stitched = Vec::new();
    // The end of the last kept unit, on the lecture clock.
    let mut covered = f64::NEG_INFINITY;
    for (position, transcript) in ordered.iter().enumerate() {
        let window = transcript.window;
        let offset = window.start_ms / 1000.0;
        let previous = position.checked_sub(1).map(|index| ordered[index].window);
        let next = ordered.get(position + 1).map(|next| next.window);
        // Midpoints of the overlaps on either side, on the lecture's clock.
        let from = previous.map_or(f64::NEG_INFINITY, |previous| {
            (window.start_ms + previous.end_ms) / 2000.0
        });
        let to = next.map_or(f64::INFINITY, |next| {
            (next.start_ms + window.end_ms) / 2000.0
        });
        let keep = |start: f64| start >= from && start < to;
        // Voxtral 3 can return overlapping segments within one response. Only
        // earlier windows provide evidence of a repeated boundary segment.
        let covered_before_window = covered;

        for segment in &transcript.segments {
            let shifted = TranscriptSegment {
                start: segment.start + offset,
                end: segment.end + offset,
                text: segment.text.clone(),
                words: segment
                    .words
                    .iter()
                    .map(|word| shift_word(word, offset))
                    .collect(),
            };
            let Some(kept) = keep_words(shifted, keep) else {
                continue;
            };
            if js_trim(&kept.text).is_empty() {
                continue;
            }
            if kept.words.is_empty() && kept.end <= covered_before_window + REPEAT_TOLERANCE_S {
                continue;
            }
            covered = covered.max(kept.end);
            stitched.push(kept);
        }
    }
    stitched
}

/// `/[.!?…]["»”’)\]]*$/`: a sentence end, behind any closing quotes or
/// brackets.
fn ends_sentence(text: &str) -> bool {
    let trimmed = text.trim_end_matches(['"', '»', '”', '’', ')', ']']);
    trimmed.ends_with(['.', '!', '?', '…'])
}

fn units(segments: &[TranscriptSegment]) -> Vec<TranscriptWord> {
    segments
        .iter()
        .flat_map(|segment| {
            if segment.words.is_empty() {
                vec![TranscriptWord {
                    text: js_trim(&segment.text).to_owned(),
                    start: segment.start,
                    end: segment.end,
                    confidence: None,
                }]
            } else {
                segment.words.clone()
            }
        })
        .collect()
}

pub fn group_paragraphs(segments: &[TranscriptSegment]) -> Vec<TranscriptParagraph> {
    let mut paragraphs = Vec::new();
    let mut current: Vec<TranscriptWord> = Vec::new();

    let close = |current: &mut Vec<TranscriptWord>, paragraphs: &mut Vec<TranscriptParagraph>| {
        if current.is_empty() {
            return;
        }
        let words = std::mem::take(current);
        paragraphs.push(TranscriptParagraph {
            start_ms: js_round(words[0].start * 1000.0),
            end_ms: js_round(words[words.len() - 1].end * 1000.0),
            words,
        });
    };

    for unit in units(segments) {
        if unit.text.is_empty() {
            continue;
        }
        if let Some(previous) = current.last() {
            let gap = (unit.start - previous.end) * 1000.0;
            let span = (unit.start - current[0].start) * 1000.0;
            let sentence_done = ends_sentence(&previous.text);
            if (sentence_done && gap >= PARAGRAPH_PAUSE_MS)
                || (sentence_done && span >= PARAGRAPH_TARGET_MS)
                || gap >= LONG_GAP_MS
                || span >= PARAGRAPH_CEILING_MS
            {
                close(&mut current, &mut paragraphs);
            }
        }
        current.push(unit);
    }
    close(&mut current, &mut paragraphs);
    paragraphs
}

fn flagged(confidence: Option<f64>) -> bool {
    confidence.is_some_and(|confidence| confidence < REVIEW_CONFIDENCE)
}

struct Run {
    text: String,
    marked: bool,
}

fn text_node(run: &Run) -> Value {
    if run.marked {
        json!({
            "type": "text",
            "text": run.text,
            "marks": [{ "type": "highlight", "attrs": { "color": "var(--nb-mark)" } }],
        })
    } else {
        json!({ "type": "text", "text": run.text })
    }
}

/// Paragraph content, joining consecutive doubtful words into one highlight
/// so a misheard phrase is one passage to review, not five.
fn paragraph_content(paragraph: &TranscriptParagraph) -> (Vec<Value>, usize) {
    let mut content = Vec::new();
    let mut passages = 0;
    let mut run: Option<Run> = None;
    for (index, word) in paragraph.words.iter().enumerate() {
        let marked = flagged(word.confidence);
        let separator = if index == 0 { "" } else { " " };
        if let Some(current) = run.as_mut().filter(|current| current.marked == marked) {
            current.text.push_str(separator);
            current.text.push_str(&word.text);
            continue;
        }
        let mut text = String::new();
        if let Some(mut previous) = run.take() {
            // The space belongs to the plain side, so a highlight starts on a
            // word.
            if previous.marked {
                text.push_str(separator);
            } else {
                previous.text.push_str(separator);
            }
            content.push(text_node(&previous));
        }
        text.push_str(&word.text);
        run = Some(Run { text, marked });
        if marked {
            passages += 1;
        }
    }
    if let Some(run) = run {
        content.push(text_node(&run));
    }
    (content, passages)
}

/// Paragraph blocks anchored to `recording_id`, and how many passages were
/// highlighted for review.
pub fn transcript_blocks(
    paragraphs: &[TranscriptParagraph],
    recording_id: &str,
) -> (Vec<Value>, usize) {
    let mut passages = 0;
    let blocks = paragraphs
        .iter()
        .map(|paragraph| {
            let (content, found) = paragraph_content(paragraph);
            passages += found;
            json!({
                "type": "paragraph",
                "attrs": {
                    "audioAnchor": { "recordingId": recording_id, "offsetMs": paragraph.start_ms },
                },
                "content": content,
            })
        })
        .collect();
    (blocks, passages)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, start: f64, confidence: Option<f64>) -> TranscriptWord {
        TranscriptWord {
            text: text.to_owned(),
            start,
            end: start + 0.3,
            confidence,
        }
    }

    fn segment(words: Vec<TranscriptWord>) -> TranscriptSegment {
        TranscriptSegment {
            start: words[0].start,
            end: words[words.len() - 1].end,
            text: words
                .iter()
                .map(|word| word.text.as_str())
                .collect::<Vec<_>>()
                .join(" "),
            words,
        }
    }

    fn window(index: f64, start_ms: f64, end_ms: f64) -> AsrWindow {
        AsrWindow {
            index,
            start_ms,
            end_ms,
        }
    }

    #[test]
    fn keeps_each_side_of_the_overlap_midpoint() {
        let stitched = stitch_windows(&[
            WindowTranscript {
                window: window(0.0, 0.0, 63_000.0),
                segments: vec![segment(vec![
                    word("avant", 59.0, Some(0.95)),
                    word("milieu", 61.0, Some(0.95)),
                    word("doublon", 62.0, Some(0.95)),
                ])],
            },
            WindowTranscript {
                window: window(1.0, 60_000.0, 120_000.0),
                segments: vec![segment(vec![
                    word("milieu", 1.0, Some(0.95)),
                    word("doublon", 2.0, Some(0.95)),
                    word("après", 10.0, Some(0.95)),
                ])],
            },
        ]);
        let texts: Vec<String> = stitched
            .iter()
            .flat_map(|segment| segment.words.iter())
            .map(|word| format!("{}@{}", word.text, word.start))
            .collect();
        assert_eq!(texts, ["avant@59", "milieu@61", "doublon@62", "après@70"]);
    }

    #[test]
    fn a_sentence_end_may_hide_behind_closing_punctuation() {
        assert!(ends_sentence("fin."));
        assert!(ends_sentence("«fin.»"));
        assert!(!ends_sentence("« fin. »"));
        assert!(ends_sentence("(vraiment ?)\""));
        assert!(!ends_sentence("mot"));
        assert!(!ends_sentence(".mot"));
    }

    #[test]
    fn rounds_halves_as_javascript_does() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_round(1234.4999), 1234.0);
    }

    #[test]
    fn a_doubtful_run_is_one_passage_and_null_is_never_doubtful() {
        let paragraphs = group_paragraphs(&[segment(vec![
            word("le", 0.0, Some(0.95)),
            word("sique", 0.3, Some(0.3)),
            word("le", 0.6, Some(0.12)),
            word("de", 0.9, Some(0.95)),
            word("Calvin", 1.2, None),
        ])]);
        let (blocks, passages) = transcript_blocks(&paragraphs, "rec-1");
        assert_eq!(passages, 1);
        assert_eq!(
            blocks[0]["content"],
            json!([
                { "type": "text", "text": "le " },
                {
                    "type": "text",
                    "text": "sique le",
                    "marks": [{ "type": "highlight", "attrs": { "color": "var(--nb-mark)" } }],
                },
                { "type": "text", "text": " de Calvin" },
            ])
        );
    }

    #[test]
    fn a_missing_confidence_round_trips_as_null() {
        let json = serde_json::to_string(&word("mot", 1.0, None)).unwrap();
        assert!(json.contains(r#""confidence":null"#));
    }
}
