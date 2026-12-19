//! A flashcard deck as Anki's tab-separated import text.

use serde::Deserialize;

use crate::unicode::{collapse_whitespace, js_trim};

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CardKind {
    Basic,
    Cloze,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS), ts(optional_fields))]
#[derive(Debug, Clone, Deserialize)]
pub struct Card {
    pub kind: CardKind,
    pub front: String,
    #[serde(default)]
    pub back: String,
    #[serde(default)]
    pub hint: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Clone, Deserialize)]
pub struct Deck {
    pub title: String,
    pub cards: Vec<Card>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS), ts(optional_fields))]
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnkiOptions {
    pub deck_prefix: Option<String>,
    /// `["notabene"]` when absent.
    pub extra_tags: Option<Vec<String>>,
}

/// Escaped as HTML, line breaks as `<br>`, a tab never ending the field.
fn field(value: &str) -> String {
    let escaped = value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace("\r\n", "<br>")
        .replace('\n', "<br>")
        .replace('\t', " ");
    js_trim(&escaped).to_owned()
}

/// A tag cannot contain a space.
fn tag(value: &str) -> String {
    collapse_whitespace(js_trim(value), "-")
}

/// `::` would nest the deck; a line break would end the header line.
fn deck_name(title: &str) -> String {
    let mut out = String::new();
    let mut in_break = false;
    for character in title.replace("::", ":").chars() {
        if matches!(character, '\r' | '\n' | '\t') {
            if !in_break {
                out.push(' ');
            }
            in_break = true;
        } else {
            out.push(character);
            in_break = false;
        }
    }
    let trimmed = js_trim(&out);
    if trimmed.is_empty() {
        "NotaBene".to_owned()
    } else {
        trimmed.to_owned()
    }
}

pub fn deck_to_anki_tsv(deck: &Deck, options: &AnkiOptions) -> String {
    let extra = options
        .extra_tags
        .clone()
        .unwrap_or_else(|| vec!["notabene".to_owned()]);
    let tags: Vec<String> = extra
        .iter()
        .map(|value| tag(value))
        .filter(|t| !t.is_empty())
        .collect();
    let name = match &options.deck_prefix {
        Some(prefix) if !prefix.is_empty() => {
            format!("{}::{}", deck_name(prefix), deck_name(&deck.title))
        }
        _ => deck_name(&deck.title),
    };

    let mut lines = vec![
        "#separator:tab".to_owned(),
        "#html:true".to_owned(),
        format!("#deck:{name}"),
        "#columns:Front\tBack\tTags".to_owned(),
        "#tags column:3".to_owned(),
    ];
    let mut current = None;
    for kind in [CardKind::Basic, CardKind::Cloze] {
        for card in deck.cards.iter().filter(|card| card.kind == kind) {
            if current != Some(kind) {
                lines.push(format!(
                    "#notetype:{}",
                    if kind == CardKind::Cloze {
                        "Cloze"
                    } else {
                        "Basic"
                    }
                ));
                current = Some(kind);
            }
            let front = match card.hint.as_deref() {
                Some(hint) if !hint.is_empty() => {
                    format!("{}<br><i>{}</i>", field(&card.front), field(hint))
                }
                _ => field(&card.front),
            };
            let row_tags: Vec<String> = tags
                .iter()
                .cloned()
                .chain(card.tags.iter().map(|value| tag(value)))
                .filter(|t| !t.is_empty())
                .collect();
            lines.push(format!(
                "{front}\t{}\t{}",
                field(&card.back),
                row_tags.join(" ")
            ));
        }
    }
    format!("{}\n", lines.join("\n"))
}

pub fn anki_file_name(deck: &Deck) -> String {
    format!("{}-anki.txt", super::slug(&deck.title, "flashcards"))
}
