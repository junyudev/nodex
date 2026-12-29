//! A message being written: the formatting its editor draws, and everything else as source.
//!
//! A message stays Nodex Markdown while it is written. Its editor draws a small part of the
//! language: bold, italic, strikethrough, inline code, links, lists, quotes and code Blocks.
//! Everything else, such as headings, tables, math, directives and emphasis with underscores,
//! is the text its author typed, and takes effect once the message is sent.
//!
//! A draft is therefore the source without the marks of the formatting it draws. Two rules
//! follow, and `draft/tests.rs` holds them against random text:
//!
//! - Reading what was written shows the same draft. Text that would read as formatting it does
//!   not show takes a backslash, and nothing else does.
//! - Blocks that were not edited keep the source they were read from.
//!
//! A draft's lines are the message's lines. Where Markdown needs a blank line to keep two
//! Blocks apart, as between a list and the line after it, the writer adds it and the reader
//! leaves it out, so the draft shows only the blank lines its author means.

mod read;
#[cfg(test)]
mod tests;
mod write;

use serde::{Deserialize, Serialize};

pub use read::read;
pub use write::write;

/// One Block of a draft.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct DraftBlock {
    #[serde(flatten)]
    pub kind: DraftKind,
    /// The text this Block was read from, while the Block is unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum DraftKind {
    /// One line of the message, blank lines included.
    Line {
        content: Vec<DraftText>,
    },
    Code {
        /// What follows the opening fence, such as the language.
        info: String,
        text: String,
    },
    Quote {
        blocks: Vec<DraftBlock>,
    },
    List {
        /// The first number of a numbered list. A bulleted list has none.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start: Option<u32>,
        items: Vec<DraftItem>,
    },
}

/// A list item. Its first Block is a line, which stands beside its marker.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct DraftItem {
    /// Whether a task is done. An ordinary item has no checkbox.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    pub blocks: Vec<DraftBlock>,
}

/// Text with the formatting a draft draws.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct DraftText {
    pub text: String,
    #[serde(flatten)]
    pub style: DraftStyle,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default)]
pub struct DraftStyle {
    #[serde(skip_serializing_if = "is_false")]
    pub bold: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub strike: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub code: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub href: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !value
}

impl DraftBlock {
    pub(crate) fn new(kind: DraftKind) -> Self {
        Self { kind, source: None }
    }

    pub(crate) fn line(content: Vec<DraftText>) -> Self {
        Self::new(DraftKind::Line { content })
    }

    /// A line's text without its formatting.
    fn plain(&self) -> String {
        match &self.kind {
            DraftKind::Line { content } => content.iter().map(|run| run.text.as_str()).collect(),
            _ => String::new(),
        }
    }

    /// A line of nothing but whitespace, which Markdown reads as a blank line.
    fn is_blank(&self) -> bool {
        matches!(&self.kind, DraftKind::Line { content }
            if content.iter().all(|run| run.text.trim().is_empty() && !run.style.code))
    }
}

/// Whether Markdown needs a blank line between two Blocks that are neighbors in a draft.
fn needs_blank_line(before: &DraftKind, after: &DraftKind) -> bool {
    match after {
        // A line after a list or a quote would continue its last line.
        DraftKind::Line { .. } => {
            matches!(before, DraftKind::List { .. } | DraftKind::Quote { .. })
        }
        DraftKind::Quote { .. } => matches!(before, DraftKind::Quote { .. }),
        DraftKind::List { start, items } => match before {
            DraftKind::Code { .. } => false,
            // An item can follow an item whatever its number.
            DraftKind::List { start: first, .. } if first.is_some() == start.is_some() => false,
            // Only a list that starts at one, with text in its first item, can follow a line.
            _ => {
                start.is_some_and(|start| start != 1)
                    || items.first().is_none_or(|item| {
                        item.checked.is_none()
                            && item.blocks.first().is_none_or(DraftBlock::is_blank)
                    })
            }
        },
        DraftKind::Code { .. } => false,
    }
}

/// Joins neighboring text of one style.
fn push_text(out: &mut Vec<DraftText>, text: &str, style: &DraftStyle) {
    if text.is_empty() {
        return;
    }
    match out.last_mut().filter(|last| last.style == *style) {
        Some(last) => last.text.push_str(text),
        None => out.push(DraftText {
            text: text.to_owned(),
            style: style.clone(),
        }),
    }
}

/// Reads a message as the draft its editor shows, as JSON.
pub fn read_json(markdown: &str) -> serde_json::Value {
    serde_json::to_value(read(markdown)).unwrap_or_default()
}

/// The message a draft given as JSON says.
pub fn write_json(blocks: &serde_json::Value) -> Result<String, serde_json::Error> {
    Vec::<DraftBlock>::deserialize(blocks).map(|blocks| write(&blocks))
}
