//! Building blocks every reader uses to write Page bodies, so the same source idea reads
//! the same in Nodex whichever app it came from.

use nodex_markdown::{
    Attachment, AttachmentKind, Block, BlockKind, Cell, Colors, DateMention, Inline, Style,
    StyledText, Table,
};

/// Plain text.
pub fn text(value: impl Into<String>) -> Inline {
    Inline::Text {
        text: value.into(),
        style: Style::default(),
    }
}

/// A mention of a Page, which always shows the Page's current title.
pub fn page_mention(page_id: &str) -> Inline {
    Inline::PageMention {
        page: page_id.to_owned(),
    }
}

/// The deep link of a Page, or of one Block inside it.
pub fn page_url(page_id: &str, block_id: Option<&str>) -> String {
    match block_id {
        Some(block) => format!("nodex://pages/{page_id}#{block}"),
        None => format!("nodex://pages/{page_id}"),
    }
}

/// The address a body uses for a Library File.
pub fn file_url(file_id: &str) -> String {
    format!("nodex://files/{file_id}")
}

/// A link with its own text.
pub fn link(href: impl Into<String>, label: impl Into<String>) -> Inline {
    Inline::Link {
        href: href.into(),
        content: vec![StyledText {
            text: label.into(),
            style: Style::default(),
        }],
    }
}

/// A File shown as an attachment chip, for anything that is not an image.
pub fn attachment(file_id: &str, name: &str, mime: Option<&str>, bytes: Option<u64>) -> Inline {
    Inline::Attachment(Attachment {
        kind: AttachmentKind::File,
        link: false,
        source: file_url(file_id),
        name: name.to_owned(),
        mime: mime.map(str::to_owned),
        bytes,
        origin: None,
    })
}

/// A date mention for an ISO date (`YYYY-MM-DD`) or an RFC 3339 date-time with offset.
/// Returns `None` for anything else, so callers keep the original text.
pub fn date_mention(value: &str) -> Option<Inline> {
    let value = value.trim();
    let accepted = match value.as_bytes() {
        [_, _, _, _, b'-', _, _, b'-', _, _] => {
            chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
        }
        [_, _, _, _, b'-', _, _, b'-', _, _, b'T', ..] => {
            (value.ends_with('Z')
                || value
                    .get(11..)
                    .is_some_and(|time| time.contains(['+', '-'])))
                && chrono::DateTime::parse_from_rfc3339(value)
                    .is_ok_and(|date| chrono::Timelike::nanosecond(&date) < 1_000_000_000)
        }
        _ => false,
    };
    accepted.then(|| {
        Inline::DateMention(DateMention {
            start: value.to_owned(),
            end: None,
            tz: None,
            format: None,
            time_format: None,
            reminder: None,
        })
    })
}

/// A paragraph Block.
pub fn paragraph(content: Vec<Inline>) -> Block {
    Block {
        id: None,
        kind: BlockKind::Paragraph {
            text: content,
            colors: Colors::default(),
        },
        children: Vec::new(),
    }
}

/// The table that opens a Page with the source's properties: names in a header column,
/// values beside them. Returns `None` when there is nothing to show.
pub fn properties_table(rows: Vec<(String, Vec<Inline>)>) -> Option<Block> {
    if rows.is_empty() {
        return None;
    }
    let cell = |content: Vec<Inline>| Cell {
        text: content,
        ..Cell::default()
    };
    Some(Block {
        id: None,
        kind: BlockKind::Table(Table {
            rows: rows
                .into_iter()
                .map(|(name, value)| vec![cell(vec![text(name)]), cell(value)])
                .collect(),
            header_row: false,
            header_column: true,
            widths: Vec::new(),
            color: None,
        }),
        children: Vec::new(),
    })
}

/// Joins several values of one property with commas.
pub fn join_values(values: Vec<Vec<Inline>>) -> Vec<Inline> {
    let mut joined = Vec::new();
    for (index, value) in values.into_iter().enumerate() {
        if index > 0 {
            joined.push(text(", "));
        }
        joined.extend(value);
    }
    joined
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn properties_table_reads_back_exactly() {
        let table = properties_table(vec![
            ("Author".into(), vec![text("Ada")]),
            ("Read".into(), vec![date_mention("2024-01-05").unwrap()]),
        ])
        .unwrap();
        let mut blocks = vec![table];
        nodex_markdown::normalize_blocks(&mut blocks);
        let written = nodex_markdown::write(&blocks);
        let read = nodex_markdown::read(&written, nodex_markdown::ReadOptions::EXACT).unwrap();
        assert_eq!(read, blocks);
    }

    #[test]
    fn date_mentions_accept_only_iso_forms() {
        assert!(date_mention("2024-01-05").is_some());
        assert!(date_mention("2024-01-05T10:15:00Z").is_some());
        assert!(date_mention("2024-01-05T10:15:00+08:00").is_some());
        assert!(date_mention("January 5").is_none());
        assert!(date_mention("2024-02-30").is_none());
        assert!(date_mention("Préférence").is_none());
        assert!(date_mention("非日期文字").is_none());
        assert!(date_mention("2024-01-05T10:15").is_none());
    }
}
