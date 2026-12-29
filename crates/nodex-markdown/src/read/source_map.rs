//! Where the parsed structure stands in the text it was read from.
//!
//! The parser sees prepared text, in which tokens stand for Nodex syntax and a container's
//! lines may be rewritten. A position it reports is only a position in the original text once
//! those changes are taken back.

use super::{columns::Columns, parser_options, syntax::Syntax};
use crate::ReadOptions;
use comrak::{
    Arena,
    nodes::{AstNode, LineColumn},
    parse_document,
};
use std::ops::Range;

pub(crate) struct SourceMap<'s> {
    syntax: &'s Syntax,
    columns: Columns,
    prepared: Lines<'s>,
    staged: Option<Lines<'s>>,
    source: Lines<'s>,
}

/// Parses `source`, whose lines end with `\n`, and reads the structure with its positions.
/// None when the text nests deeper than the language reads.
pub(crate) fn with_source<R>(
    source: &str,
    read: impl for<'a> FnOnce(&'a AstNode<'a>, &SourceMap<'_>) -> R,
) -> Option<R> {
    let mut syntax = Syntax::new(source, ReadOptions::BOUNDARY);
    let mut prepared = syntax.prepare(source).ok()?;
    // A marker alone on the last line is an empty item only once its line ends.
    prepared.push('\n');
    let arena = Arena::new();
    let root = parse_document(&arena, &prepared, &parser_options());
    let map = SourceMap {
        columns: Columns::new(prepared.split('\n')),
        prepared: Lines::new(&prepared),
        staged: syntax.staged.as_deref().map(Lines::new),
        source: Lines::new(source),
        syntax: &syntax,
    };
    Some(read(root, &map))
}

struct Lines<'s> {
    text: &'s str,
    starts: Vec<usize>,
}

impl<'s> Lines<'s> {
    fn new(text: &'s str) -> Self {
        let mut starts = vec![0];
        starts.extend(text.match_indices('\n').map(|(index, _)| index + 1));
        Self { text, starts }
    }

    fn range(&self, line: usize) -> Range<usize> {
        let start = self.starts.get(line).copied().unwrap_or(self.text.len());
        let end = self
            .starts
            .get(line + 1)
            .map_or(self.text.len(), |next| next - 1);
        start..end
    }

    fn line(&self, line: usize) -> &'s str {
        &self.text[self.range(line)]
    }

    fn containing(&self, offset: usize) -> usize {
        self.starts
            .partition_point(|start| *start <= offset)
            .saturating_sub(1)
    }
}

impl SourceMap<'_> {
    /// The lines a Block stands on, counted from zero. Blank lines it ends in are its own only
    /// as the parser counts them.
    pub fn lines<'a>(&self, node: &'a AstNode<'a>) -> Range<usize> {
        let position = node.data.borrow().sourcepos;
        let first = self.prepared.range(position.start.line.saturating_sub(1));
        let last = self.prepared.range(position.end.line.saturating_sub(1));
        self.source_line(first.start)..self.source_line(last.end) + 1
    }

    /// The offset of a position the parser reports for `node`. None inside Nodex syntax, and on
    /// a line that syntax rewrote.
    pub fn offset<'a>(&self, node: &'a AstNode<'a>, position: LineColumn) -> Option<usize> {
        let line = self.prepared.range(position.line.saturating_sub(1));
        let offset = line.start + self.columns.offset(node, position);
        let Some(staged) = &self.staged else {
            return Some(offset);
        };
        let offset = self.staged_offset(offset).ok()?;
        let line = staged.containing(offset);
        let column = offset - staged.starts[line];
        let number = self.number(line)?;
        let (text, original) = (staged.line(line), self.source.line(number));
        let start = self.source.starts[number];
        if text == original {
            return Some(start + column);
        }
        // Colons that open no container are escaped before they are parsed.
        let colons = text.find('\\')?;
        (text[..colons] == original[..colons.min(original.len())]
            && text[colons + 1..] == original[colons..])
            .then(|| start + column - usize::from(column > colons))
    }

    /// A link's destination, with the syntax in it as written.
    pub fn destination(&self, url: &str) -> String {
        self.syntax.materialize(url)
    }

    /// Where prepared text stands before tokens, or the end of the source of the token it is in.
    fn staged_offset(&self, offset: usize) -> Result<usize, usize> {
        let index = self
            .syntax
            .moves
            .partition_point(|step| step.prepared.start < offset);
        let Some(step) = index.checked_sub(1).map(|index| &self.syntax.moves[index]) else {
            return Ok(offset);
        };
        if offset < step.prepared.end {
            return Err(step.source.end);
        }
        Ok(step.source.end + offset - step.prepared.end)
    }

    fn source_line(&self, prepared: usize) -> usize {
        let Some(staged) = &self.staged else {
            return self.prepared.containing(prepared);
        };
        let offset = self.staged_offset(prepared).unwrap_or_else(|end| end);
        // A container without a closing line ends on its last written one.
        (0..=staged.containing(offset))
            .rev()
            .find_map(|line| self.number(line))
            .unwrap_or(0)
    }

    fn number(&self, staged_line: usize) -> Option<usize> {
        self.syntax
            .line_numbers
            .get(staged_line)
            .and_then(|number| number.checked_sub(1))
    }
}
