//! Reads a message as its draft: its source without the marks of the formatting a draft draws.

use comrak::nodes::{AstNode, LineColumn, ListType, NodeValue};
use std::{collections::BTreeSet, ops::Range};

use super::{DraftBlock, DraftItem, DraftKind, DraftStyle, DraftText, needs_blank_line, push_text};
use crate::read::{SourceMap, with_source};

/// Lists and quotes nested deeper than this stay source.
const DEPTH: usize = 32;

/// Reads a message as the draft its editor shows.
pub fn read(markdown: &str) -> Vec<DraftBlock> {
    let source = markdown.replace("\r\n", "\n").replace('\r', "\n");
    Reading {
        sources: true,
        ..Reading::default()
    }
    .blocks(&source)
}

/// Where text stands, which decides what its first line and its indentation mean.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub(super) enum Place {
    #[default]
    Message,
    /// A list item, from its first line.
    Item,
    /// Further into a list item, or in a quote.
    Nested,
}

/// Reads text where it stands, without recording sources.
pub(super) fn read_in(source: &str, place: Place) -> Vec<DraftBlock> {
    Reading {
        place,
        ..Reading::default()
    }
    .blocks(source)
}

/// Reads with every backslash escape taken as one, whether or not it does anything.
pub(super) fn read_escapes(source: &str, place: Place) -> Vec<DraftBlock> {
    Reading {
        place,
        every_escape: true,
        ..Reading::default()
    }
    .blocks(source)
}

#[derive(Clone, Copy, Default)]
struct Reading {
    place: Place,
    every_escape: bool,
    sources: bool,
    depth: usize,
}

impl Reading {
    fn blocks(self, source: &str) -> Vec<DraftBlock> {
        let lines: Vec<_> = source.split('\n').collect();
        let mut blocks = (self.depth < DEPTH)
            .then(|| with_source(source, |root, map| self.children(root, map, &lines)))
            .flatten()
            .unwrap_or_else(|| lines.iter().map(|line| source_line(line)).collect());
        drop_separators(&mut blocks);
        blocks
    }

    fn children<'a>(
        self,
        root: &'a AstNode<'a>,
        map: &SourceMap<'_>,
        lines: &[&str],
    ) -> Vec<DraftBlock> {
        let mut out: Vec<DraftBlock> = Vec::new();
        let mut next = 0;
        for node in root.children() {
            let mut range = map.lines(node);
            range.start = range.start.max(next);
            range.end = range.end.min(lines.len()).max(range.start);
            let unclosed = matches!(&node.data.borrow().value,
                NodeValue::CodeBlock(code) if code.fenced && !code.closed);
            if unclosed {
                range.end = lines.len();
            }
            while !unclosed && !range.is_empty() && lines[range.end - 1].trim().is_empty() {
                range.end -= 1;
            }
            if range.is_empty() {
                continue;
            }
            out.extend(
                lines[next..range.start]
                    .iter()
                    .map(|line| source_line(line)),
            );
            next = range.end;
            for block in self.block(node, map, lines, range, !unclosed) {
                match out.last_mut() {
                    Some(last) if continues(last, &block) => extend_list(last, block),
                    _ => out.push(block),
                }
            }
        }
        out.extend(lines[next..].iter().map(|line| source_line(line)));
        out
    }

    fn block<'a>(
        self,
        node: &'a AstNode<'a>,
        map: &SourceMap<'_>,
        lines: &[&str],
        range: Range<usize>,
        closed: bool,
    ) -> Vec<DraftBlock> {
        let own = &lines[range.clone()];
        let drawn = |kind, own: &[&str]| DraftBlock {
            kind,
            source: (self.sources && closed).then(|| own.join("\n")),
        };
        match &node.data.borrow().value {
            NodeValue::List(list) => {
                let ordered = list.list_type == ListType::Ordered;
                let starts: Vec<_> = node
                    .children()
                    .map(|item| map.lines(item).start.saturating_sub(range.start))
                    .collect();
                let mut out = Vec::new();
                for (index, item) in node.children().enumerate() {
                    let start = starts[index].min(own.len() - 1);
                    let next = starts
                        .get(index + 1)
                        .map_or(own.len(), |next| *next)
                        .clamp(start + 1, own.len());
                    // Blank lines after an item show where they are, between two lists.
                    let mut end = next;
                    while end > start + 1 && own[end - 1].trim().is_empty() {
                        end -= 1;
                    }
                    let checked = match &item.data.borrow().value {
                        NodeValue::TaskItem(task) => Some(task.symbol.is_some()),
                        _ => None,
                    };
                    let content = item_content(&own[start..end], checked.is_some());
                    let list = DraftKind::List {
                        start: ordered.then(|| u32::try_from(list.start + index).unwrap_or(1)),
                        items: vec![DraftItem {
                            checked,
                            blocks: item_blocks(self.inside(Place::Item, &content)),
                        }],
                    };
                    let block = drawn(list, &own[start..end]);
                    match out.last_mut() {
                        Some(last) if continues(last, &block) => extend_list(last, block),
                        _ => out.push(block),
                    }
                    out.extend(own[end..next].iter().map(|line| source_line(line)));
                }
                out
            }
            NodeValue::BlockQuote | NodeValue::Alert(_) => {
                let blocks = self.inside(Place::Nested, &quote_content(own));
                vec![drawn(DraftKind::Quote { blocks }, own)]
            }
            NodeValue::CodeBlock(code) if code.fenced => {
                let opening = own[0].trim();
                let marker = opening.chars().next().filter(|c| matches!(c, '`' | '~'));
                let info = marker.map(|marker| opening.trim_start_matches(marker).trim());
                match info {
                    // Math is source, however it is fenced.
                    Some(info) if !is_math(info) => {
                        let text = code.literal.strip_suffix('\n').unwrap_or(&code.literal);
                        let kind = DraftKind::Code {
                            info: info.to_owned(),
                            text: text.to_owned(),
                        };
                        vec![drawn(kind, own)]
                    }
                    _ => own.iter().map(|line| source_line(line)).collect(),
                }
            }
            _ => self.text(node, map, lines, range),
        }
    }

    fn inside(self, place: Place, content: &str) -> Vec<DraftBlock> {
        Self {
            place,
            sources: false,
            depth: self.depth + 1,
            ..self
        }
        .blocks(content)
    }

    /// Lines of text: their source, less the marks of the formatting in them.
    fn text<'a>(
        self,
        node: &'a AstNode<'a>,
        map: &SourceMap<'_>,
        lines: &[&str],
        range: Range<usize>,
    ) -> Vec<DraftBlock> {
        let own = &lines[range.clone()];
        let paragraph = matches!(node.data.borrow().value, NodeValue::Paragraph);
        let formatted = paragraph
            || matches!(
                node.data.borrow().value,
                NodeValue::Heading(_) | NodeValue::Table(_)
            );
        if !formatted {
            return own.iter().map(|line| source_line(line)).collect();
        }
        let source = own.join("\n");
        let mut marks = Marks {
            map,
            source: &source,
            start: lines[..range.start].iter().map(|line| line.len() + 1).sum(),
            cuts: Vec::new(),
            styles: Vec::new(),
            escapes: Vec::new(),
        };
        marks.children(node);
        let leads = self.place == Place::Item
            && lines[..range.start]
                .iter()
                .all(|line| line.trim().is_empty());
        let working = self.working_escapes(&source, &marks.escapes, leads);
        for (offset, character) in &marks.escapes {
            if working.contains(character) {
                marks.cuts.push(*offset..offset + 1);
            }
        }
        // Indentation is nesting inside a list or a quote, and text everywhere else.
        let mut blocks = marks.lines(paragraph && self.place != Place::Message);
        if self.sources {
            for (block, line) in blocks.iter_mut().zip(own) {
                block.source = (*block != source_line(line)).then(|| (*line).to_owned());
            }
        }
        blocks
    }

    /// The characters whose backslashes do something. Together, the backslashes before one
    /// character either keep it from formatting text or are text themselves, as in `\d+\.\d+`.
    fn working_escapes(
        self,
        source: &str,
        escapes: &[(usize, char)],
        leads_item: bool,
    ) -> BTreeSet<char> {
        let characters: BTreeSet<_> = escapes.iter().map(|(_, c)| *c).collect();
        if self.every_escape || characters.is_empty() {
            return characters;
        }
        let reading = read_escapes(source, self.place);
        let works = |character: &char| {
            let mut bare = String::with_capacity(source.len());
            let mut next = 0;
            for (offset, _) in escapes.iter().filter(|(_, c)| c == character) {
                bare.push_str(&source[next..*offset]);
                next = offset + 1;
            }
            bare.push_str(&source[next..]);
            // Text that leads an item can also become its checkbox.
            leads_item && starts_with_checkbox(&bare) || read_escapes(&bare, self.place) != reading
        };
        characters.into_iter().filter(works).collect()
    }
}

fn is_math(info: &str) -> bool {
    let language = info.split_whitespace().next();
    language.is_some_and(|word| word.eq_ignore_ascii_case("math"))
}

pub(super) fn starts_with_checkbox(source: &str) -> bool {
    match source.trim_start().as_bytes() {
        [b'[', b' ' | b'x' | b'X', b']', rest @ ..] => {
            rest.first().is_none_or(u8::is_ascii_whitespace)
        }
        _ => false,
    }
}

/// A list continues across a change of marker, as its Blocks do.
fn continues(before: &DraftBlock, after: &DraftBlock) -> bool {
    match (&before.kind, &after.kind) {
        (DraftKind::List { start: before, .. }, DraftKind::List { start: after, .. }) => {
            before.is_some() == after.is_some()
        }
        _ => false,
    }
}

fn extend_list(before: &mut DraftBlock, after: DraftBlock) {
    let DraftKind::List { items: added, .. } = after.kind else {
        return;
    };
    if let DraftKind::List { items, .. } = &mut before.kind {
        items.extend(added);
    }
    if let (Some(source), Some(added)) = (&mut before.source, after.source) {
        source.push('\n');
        source.push_str(&added);
    }
}

/// An item starts with a line and does not end with blank ones.
fn item_blocks(mut blocks: Vec<DraftBlock>) -> Vec<DraftBlock> {
    while blocks.len() > 1 && blocks.last().is_some_and(DraftBlock::is_blank) {
        blocks.pop();
    }
    if !matches!(
        blocks.first().map(|block| &block.kind),
        Some(DraftKind::Line { .. })
    ) {
        blocks.insert(0, DraftBlock::line(Vec::new()));
    }
    blocks
}

/// Collects what a draft leaves out of some lines, and the style of what is left.
struct Marks<'m, 's> {
    map: &'m SourceMap<'m>,
    source: &'s str,
    /// Where `source` starts in the text that was parsed.
    start: usize,
    cuts: Vec<Range<usize>>,
    styles: Vec<(Range<usize>, DraftStyle)>,
    escapes: Vec<(usize, char)>,
}

impl Marks<'_, '_> {
    fn children<'a>(&mut self, node: &'a AstNode<'a>) {
        for child in node.children() {
            self.node(child);
        }
    }

    fn node<'a>(&mut self, node: &'a AstNode<'a>) {
        let data = node.data.borrow();
        let Some(range) = self.range(node) else {
            return self.children(node);
        };
        let source = &self.source[range.clone()];
        match &data.value {
            NodeValue::Escaped => {
                if let Some(character) = source.strip_prefix('\\').and_then(|s| s.chars().next()) {
                    self.escapes.push((range.start, character));
                }
            }
            // Underscores stay text: a message names `__init__.py` far more often than it
            // emphasizes a word with them.
            NodeValue::Strong => {
                self.wrapped(node, range, &["**"], |style| style.bold = true);
            }
            NodeValue::Emph => {
                self.wrapped(node, range, &["*"], |style| style.italic = true);
            }
            NodeValue::Strikethrough => {
                self.wrapped(node, range, &["~~", "~"], |style| style.strike = true);
            }
            NodeValue::Code(code) => self.code(range, code.num_backticks),
            // A title has nowhere to show, so a link with one is source.
            NodeValue::Link(link) if source.starts_with('[') && link.title.is_empty() => {
                self.link(node, range, self.map.destination(&link.url));
            }
            // An address in angle brackets, an image and HTML are source.
            NodeValue::Link(_) if source.starts_with('<') => {}
            NodeValue::Image(_) | NodeValue::HtmlInline(_) | NodeValue::Math(_) => {}
            _ => self.children(node),
        }
    }

    fn wrapped<'a>(
        &mut self,
        node: &'a AstNode<'a>,
        range: Range<usize>,
        delimiters: &[&str],
        style: impl FnOnce(&mut DraftStyle),
    ) {
        let source = &self.source[range.clone()];
        let length = delimiters.iter().find_map(|delimiter| {
            (source.len() > delimiter.len() * 2
                && source.starts_with(delimiter)
                && source.ends_with(delimiter))
            .then_some(delimiter.len())
        });
        if let Some(length) = length {
            self.cuts.push(range.start..range.start + length);
            self.cuts.push(range.end - length..range.end);
            self.style(range, style);
        }
        self.children(node);
    }

    fn code(&mut self, range: Range<usize>, backticks: usize) {
        let source = &self.source[range.clone()];
        let Some(content) = source
            .len()
            .checked_sub(backticks)
            .and_then(|end| source.get(backticks..end))
        else {
            return;
        };
        let space = |c: char| matches!(c, ' ' | '\n');
        let padded =
            content.starts_with(space) && content.ends_with(space) && !content.trim().is_empty();
        // A line's own end is never padding to leave out.
        let leading = usize::from(padded && content.starts_with(' '));
        let trailing = usize::from(padded && content.ends_with(' '));
        self.cuts
            .push(range.start..range.start + backticks + leading);
        self.cuts.push(range.end - backticks - trailing..range.end);
        self.style(range, |style| style.code = true);
    }

    fn link<'a>(&mut self, node: &'a AstNode<'a>, range: Range<usize>, href: String) {
        if node
            .descendants()
            .any(|child| matches!(child.data.borrow().value, NodeValue::Image(_)))
        {
            return;
        }
        // A reference link, `[text][name]`, stays source, and so does a link without text.
        let label = node
            .last_child()
            .and_then(|last| self.range(last))
            .map(|last| last.end)
            .filter(|end| self.source[*end..range.end].starts_with("]("));
        if let Some(label) = label {
            self.cuts.push(range.start..range.start + 1);
            self.cuts.push(label..range.end);
            self.style(range, |style| style.href = Some(href));
        }
        self.children(node);
    }

    fn style(&mut self, range: Range<usize>, set: impl FnOnce(&mut DraftStyle)) {
        let mut style = DraftStyle::default();
        set(&mut style);
        self.styles.push((range, style));
    }

    fn position<'a>(&self, node: &'a AstNode<'a>, position: LineColumn) -> Option<usize> {
        let offset = self.map.offset(node, position)?.checked_sub(self.start)?;
        (offset <= self.source.len()).then_some(offset)
    }

    fn range<'a>(&self, node: &'a AstNode<'a>) -> Option<Range<usize>> {
        let position = node.data.borrow().sourcepos;
        let start = self.position(node, position.start)?;
        let after = LineColumn {
            column: position.end.column + 1,
            ..position.end
        };
        let end = self.position(node, after)?;
        (start < end && self.source.get(start..end).is_some()).then_some(start..end)
    }

    fn lines(mut self, trim_indentation: bool) -> Vec<DraftBlock> {
        self.cuts.sort_by_key(|cut| cut.start);
        let mut edges: Vec<_> = self
            .cuts
            .iter()
            .chain(self.styles.iter().map(|(range, _)| range))
            .flat_map(|range| [range.start, range.end])
            .chain([0, self.source.len()])
            .collect();
        edges.sort_unstable();
        edges.dedup();
        let mut lines = vec![Vec::new()];
        let mut cut = 0;
        for piece in edges.windows(2) {
            let (start, end) = (piece[0], piece[1]);
            while self.cuts.get(cut).is_some_and(|range| range.end <= start) {
                cut += 1;
            }
            let left_out = self.cuts.get(cut).is_some_and(|range| range.start <= start);
            let style = self.style_of(start..end);
            for (index, text) in self.source[start..end].split('\n').enumerate() {
                if index > 0 {
                    lines.push(Vec::new());
                }
                let line = lines.last_mut().expect("lines are never empty");
                let text = if trim_indentation && line.is_empty() {
                    text.trim_start_matches([' ', '\t'])
                } else {
                    text
                };
                if !left_out {
                    push_text(line, text, &style);
                }
            }
        }
        lines.into_iter().map(DraftBlock::line).collect()
    }

    fn style_of(&self, range: Range<usize>) -> DraftStyle {
        let mut style = DraftStyle::default();
        for (own, added) in &self.styles {
            if own.start <= range.start && range.end <= own.end {
                style.bold |= added.bold;
                style.italic |= added.italic;
                style.strike |= added.strike;
                style.code |= added.code;
                if added.href.is_some() {
                    style.href.clone_from(&added.href);
                }
            }
        }
        style
    }
}

fn source_line(line: &str) -> DraftBlock {
    let mut content: Vec<DraftText> = Vec::new();
    push_text(&mut content, line, &DraftStyle::default());
    DraftBlock::line(content)
}

/// Leaves out the blank lines the writer adds (`needs_blank_line`).
fn drop_separators(blocks: &mut Vec<DraftBlock>) {
    let mut before: Option<usize> = None;
    let mut index = 0;
    while index < blocks.len() {
        if blocks[index].is_blank() {
            index += 1;
            continue;
        }
        if let Some(before) = before
            && before + 1 < index
            && matches!(&blocks[before + 1].kind, DraftKind::Line { content } if content.is_empty())
            && needs_blank_line(&blocks[before].kind, &blocks[index].kind)
        {
            blocks.remove(before + 1);
            index -= 1;
        }
        before = Some(index);
        index += 1;
    }
}

/// An item's lines without its marker, checkbox and indentation.
fn item_content(lines: &[&str], task: bool) -> String {
    let first = lines[0];
    let indentation = first.len() - first.trim_start_matches(' ').len();
    let digits = first[indentation..]
        .bytes()
        .take_while(u8::is_ascii_digit)
        .count();
    let marker = indentation + digits + 1;
    let after = first.get(marker..).unwrap_or("");
    let spaces = columns(after, marker);
    let blank = after.trim().is_empty();
    // Code indented after the marker keeps the spaces that make it code.
    let code = spaces > 4 && !blank;
    let mut content = if code {
        without_columns(after, 1, marker)
    } else {
        after.trim_start().to_owned()
    };
    let width = marker + if code || blank { 1 } else { spaces };
    for line in &lines[1..] {
        content.push('\n');
        content.push_str(&without_columns(line, width, 0));
    }
    match content.split_once(']') {
        Some((_, rest)) if task => rest.trim_start_matches([' ', '\t']).to_owned(),
        _ => content,
    }
}

/// A quote's lines without their markers. A line without one continues the line before it.
fn quote_content(lines: &[&str]) -> String {
    let content: Vec<_> = lines
        .iter()
        .map(|line| {
            let text = line.trim_start_matches(' ');
            text.strip_prefix('>').map_or_else(
                || (*line).to_owned(),
                |rest| without_columns(rest, 1, line.len() - text.len() + 1),
            )
        })
        .collect();
    content.join("\n")
}

/// The columns of whitespace that begin `text`, which starts at column `at`.
fn columns(text: &str, at: usize) -> usize {
    let mut column = at;
    for byte in text.bytes() {
        match byte {
            b' ' => column += 1,
            b'\t' => column += 4 - column % 4,
            _ => break,
        }
    }
    column - at
}

/// `text`, which starts at column `at`, with up to `count` columns of its indentation removed.
fn without_columns(text: &str, count: usize, at: usize) -> String {
    let mut column = at;
    for (index, byte) in text.bytes().enumerate() {
        if column >= at + count {
            return format!("{}{}", " ".repeat(column - at - count), &text[index..]);
        }
        match byte {
            b' ' => column += 1,
            b'\t' => column += 4 - column % 4,
            _ => return text[index..].to_owned(),
        }
    }
    " ".repeat((column - at).saturating_sub(count))
}
