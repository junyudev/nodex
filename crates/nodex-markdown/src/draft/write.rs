//! Writes a draft as the message it shows, with the reader as the authority on what it says.

use std::{cell::RefCell, collections::HashMap};

use super::{
    DraftBlock, DraftItem, DraftKind, DraftStyle, DraftText, needs_blank_line, push_text,
    read::{Place, read_escapes, read_in, starts_with_checkbox},
};

/// The message a draft says. Writing a draft and reading it again shows the same draft.
pub fn write(blocks: &[DraftBlock]) -> String {
    let mut memo = Memo::take();
    let lines = block_lines(blocks, Place::Message, &mut memo);
    memo.keep();
    lines.join("\n")
}

/// Text written for the previous draft. An edit changes one part of a draft, and an editor
/// writes the draft after every keystroke, so the parts it left alone are not settled again.
#[derive(Default)]
struct Memo {
    before: Texts,
    now: Texts,
}

type Texts = HashMap<(Place, Vec<DraftBlock>), Written>;

thread_local! {
    static WRITTEN: RefCell<Texts> = RefCell::default();
}

/// Some Blocks as text, and what that text says: the same, less formatting Markdown has no
/// way to write.
#[derive(Clone)]
struct Written {
    lines: Vec<String>,
    says: Vec<DraftKind>,
}

impl Memo {
    fn take() -> Self {
        Self {
            before: WRITTEN.take(),
            now: HashMap::new(),
        }
    }

    fn keep(self) {
        WRITTEN.set(self.now);
    }

    fn text(
        &mut self,
        place: Place,
        blocks: &[DraftBlock],
        write: impl FnOnce() -> Written,
    ) -> Written {
        let key = (place, blocks.to_vec());
        let written = self
            .before
            .remove(&key)
            .or_else(|| self.now.get(&key).cloned())
            .unwrap_or_else(write);
        self.now.insert(key, written.clone());
        written
    }
}

/// Neighboring Blocks as written, and the same text without a backslash.
struct Part<'b> {
    blocks: &'b [DraftBlock],
    /// The blank lines before it: those the draft shows, and the one Markdown needs.
    blank: Vec<String>,
    text: Written,
    bare: Option<Written>,
}

fn block_lines(blocks: &[DraftBlock], place: Place, memo: &mut Memo) -> Vec<String> {
    let mut parts: Vec<Part> = Vec::new();
    let mut blank = Vec::new();
    let mut rest = blocks;
    while let Some(block) = rest.first() {
        if block.is_blank() {
            blank.push(block.plain());
            rest = &rest[1..];
            continue;
        }
        let before = parts.last().and_then(|part| part.blocks.last());
        // A line of spaces already keeps them apart.
        if before.is_some_and(|before| needs_blank_line(&before.kind, &block.kind))
            && blank.first().is_none_or(String::is_empty)
        {
            blank.insert(0, String::new());
        }
        let is_text =
            |block: &&DraftBlock| matches!(block.kind, DraftKind::Line { .. }) && !block.is_blank();
        let count = rest.iter().take_while(is_text).count();
        let (own, after) = rest.split_at(count.max(1));
        let (mut text, mut bare) = if count == 0 {
            let lines = structure_lines(block, memo);
            let says = vec![block.kind.clone()];
            (Written { lines, says }, None)
        } else {
            // Only what an item starts with can become its checkbox.
            let place = match place {
                Place::Item if !parts.is_empty() => Place::Nested,
                place => place,
            };
            let text = memo.text(place, own, || write_text(own, place));
            let bare = bare_text(own);
            let differs = bare.lines != text.lines;
            (text, differs.then_some(bare))
        };
        // A line indented as far as the item before it would join that item.
        if let Some(DraftKind::List { start, items }) = before.map(|before| &before.kind)
            && count > 0
        {
            let last = start.map(|start| start as usize + items.len() - 1);
            let width = last.map_or(2, |number| number.to_string().len() + 2);
            for text in [Some(&mut text), bare.as_mut()].into_iter().flatten() {
                let first = &mut text.lines[0];
                let line = first.trim_start();
                if first.starts_with('\t') || first.len() - line.len() >= width {
                    *first = line.to_owned();
                }
            }
        }
        parts.push(Part {
            blocks: own,
            blank: std::mem::take(&mut blank),
            text,
            bare,
        });
        rest = after;
    }
    if parts
        .iter()
        .any(|part| part.blocks.iter().any(opens_source))
    {
        settle_source(&mut parts, place);
    }
    let mut out = joined(&parts);
    out.extend(blank);
    out
}

fn joined(parts: &[Part]) -> Vec<String> {
    let lines = |part: &Part| [part.blank.clone(), part.text.lines.clone()].concat();
    parts.iter().flat_map(lines).collect()
}

/// Whether a line can open math, a container, HTML or a comment, which hold the lines after them
/// as source even across blank lines.
fn opens_source(block: &DraftBlock) -> bool {
    let text = block.plain();
    let text = text.trim();
    text == "\\["
        || [":::", "$$", "<"]
            .iter()
            .any(|opener| text.starts_with(opener))
}

/// Text that takes a backslash on its own takes none where the lines before it make it source.
fn settle_source(parts: &mut [Part], place: Place) {
    for index in 0..parts.len() {
        let Some(bare) = parts[index].bare.take() else {
            continue;
        };
        if says_parts(&parts[..=index], place) {
            continue;
        }
        let escaped = std::mem::replace(&mut parts[index].text, bare);
        if !says_parts(&parts[..=index], place) {
            parts[index].text = escaped;
        }
    }
}

fn says_parts(parts: &[Part], place: Place) -> bool {
    let read = read_in(&joined(parts).join("\n"), place);
    let shown = parts.iter().flat_map(|part| &part.text.says);
    read.iter()
        .filter(|block| !block.is_blank())
        .map(|block| &block.kind)
        .eq(shown)
}

fn structure_lines(block: &DraftBlock, memo: &mut Memo) -> Vec<String> {
    if let Some(source) = &block.source {
        let own = std::slice::from_ref(block);
        let written = memo.text(Place::Message, own, || Written {
            lines: source.split('\n').map(str::to_owned).collect(),
            says: read_in(source, Place::Message)
                .into_iter()
                .map(|block| block.kind)
                .collect(),
        });
        if written.says == [block.kind.clone()] {
            return written.lines;
        }
    }
    match &block.kind {
        DraftKind::Line { .. } => vec![block.plain()],
        DraftKind::Code { info, text } => {
            // A tilde fence can hold a backtick in its info.
            let marker = if info.contains('`') { '~' } else { '`' };
            let longest = text
                .split(|c| c != marker)
                .map(str::len)
                .max()
                .unwrap_or_default();
            let fence = marker.to_string().repeat(longest.max(2) + 1);
            let mut lines = vec![format!("{fence}{info}")];
            if !text.is_empty() {
                lines.extend(text.split('\n').map(str::to_owned));
            }
            lines.push(fence);
            lines
        }
        DraftKind::Quote { blocks } => {
            let mut lines = block_lines(blocks, Place::Nested, memo);
            if lines.is_empty() {
                lines.push(String::new());
            }
            for line in &mut lines {
                line.insert_str(0, if line.is_empty() { ">" } else { "> " });
            }
            lines
        }
        DraftKind::List { start, items } => {
            let mut number = *start;
            let mut lines = Vec::new();
            for item in items {
                let marker = number.map_or_else(|| "-".to_owned(), |number| format!("{number}."));
                number = number.map(|number| number.saturating_add(1).min(999_999_999));
                lines.extend(item_lines(&marker, item, memo));
            }
            lines
        }
    }
}

fn item_lines(marker: &str, item: &DraftItem, memo: &mut Memo) -> Vec<String> {
    let mut blocks = &item.blocks[..];
    while let [rest @ .., last] = blocks
        && !rest.is_empty()
        && last.is_blank()
    {
        blocks = rest;
    }
    let content = block_lines(blocks, Place::Item, memo);
    let mut content = content.iter().map(String::as_str);
    let first = content.next().unwrap_or_default().trim_start();
    let checkbox = match item.checked {
        Some(true) => " [x]",
        Some(false) => " [ ]",
        None => "",
    };
    let space = if first.is_empty() { "" } else { " " };
    let mut lines = vec![format!("{marker}{checkbox}{space}{first}")];
    let indentation = " ".repeat(marker.len() + 1);
    // An item can start with only one blank line, and then its text has to follow.
    let blank_start = first.is_empty();
    lines.extend(
        content
            .skip_while(|line| blank_start && line.trim().is_empty())
            .map(|line| {
                if line.is_empty() {
                    String::new()
                } else {
                    format!("{indentation}{line}")
                }
            }),
    );
    lines
}

/// A line's formatting as Markdown can say it.
fn settled(block: &DraftBlock) -> Vec<DraftText> {
    match &block.kind {
        DraftKind::Line { content } => settle(content),
        _ => Vec::new(),
    }
}

/// Lines with the marks of their formatting and no backslashes.
fn bare_text(blocks: &[DraftBlock]) -> Written {
    let lines: Vec<_> = blocks.iter().map(settled).collect();
    Written {
        lines: lines
            .iter()
            .map(|line| render(line, &mut |_| false))
            .collect(),
        says: said(lines),
    }
}

fn said(lines: Vec<Vec<DraftText>>) -> Vec<DraftKind> {
    let kind = |content| DraftKind::Line { content };
    lines.into_iter().map(kind).collect()
}

/// Lines as they were read, with the lines between them written anew.
fn kept_text(blocks: &[DraftBlock], place: Place) -> Option<Written> {
    if blocks.iter().all(|block| block.source.is_none()) {
        return None;
    }
    let edited: Vec<_> = blocks
        .iter()
        .map(|block| DraftBlock::new(block.kind.clone()))
        .collect();
    let mut written = Written {
        lines: Vec::new(),
        says: Vec::new(),
    };
    for (block, own) in blocks.iter().zip(&edited) {
        if let Some(source) = &block.source {
            written.lines.push(source.clone());
            written.says.push(block.kind.clone());
        } else {
            let own = write_text(std::slice::from_ref(own), place);
            written.lines.extend(own.lines);
            written.says.extend(own.says);
        }
    }
    let read = read_in(&written.lines.join("\n"), place);
    let reads = read.iter().map(|block| &block.kind).eq(&written.says);
    reads.then_some(written)
}

/// Neighboring lines of text, which Markdown reads as one paragraph.
fn write_text(blocks: &[DraftBlock], place: Place) -> Written {
    if let Some(written) = kept_text(blocks, place) {
        return written;
    }
    let mut lines: Vec<_> = blocks.iter().map(settled).collect();
    let bare = bare_text(blocks);
    if lines.iter().all(|line| is_ordinary(line)) || shows(&bare.lines.join("\n"), &lines, place) {
        return bare;
    }
    // Each line on its own first: most formatting starts and ends in one line.
    let own: Vec<_> = lines
        .iter_mut()
        .zip(bare.lines)
        .enumerate()
        .map(|(index, (line, bare))| {
            let place = match place {
                Place::Item if index > 0 => Place::Nested,
                place => place,
            };
            if shows(&bare, std::slice::from_ref(line), place) {
                return bare;
            }
            let mut attempt = |changed: Option<Vec<DraftText>>| {
                *line = changed.unwrap_or_else(|| line.clone());
                escape(std::slice::from_ref(line), place).map(|mut written| written.remove(0))
            };
            let content = settled(&blocks[index]);
            attempt(None)
                .or_else(|| attempt(Some(off_punctuation(&content))))
                .or_else(|| attempt(Some(without_marks(&content))))
                .unwrap_or_else(|| blocks[index].plain())
        })
        .collect();
    let plain = || {
        lines
            .iter()
            .map(|line| without_marks(line))
            .collect::<Vec<_>>()
    };
    let (written, lines) = if shows(&own.join("\n"), &lines, place) {
        (own, lines)
    } else if let Some(written) = escape(&lines, place) {
        (written, lines)
    } else if let Some(written) = escape(&plain(), place) {
        (written, plain())
    } else {
        (own, lines)
    };
    Written {
        lines: written,
        says: said(lines),
    }
}

fn shows(source: &str, lines: &[Vec<DraftText>], place: Place) -> bool {
    if place == Place::Item && starts_with_checkbox(source) {
        return false;
    }
    is_text(&read_in(source, place), lines)
}

fn is_text(blocks: &[DraftBlock], lines: &[Vec<DraftText>]) -> bool {
    blocks.len() == lines.len()
        && blocks.iter().zip(lines).all(
            |(block, line)| matches!(&block.kind, DraftKind::Line { content } if content == line),
        )
}

/// Text that no reading can take for formatting, whatever is around it.
fn is_ordinary(line: &[DraftText]) -> bool {
    line.iter().all(|run| {
        run.style == DraftStyle::default() && !run.text.contains(['*', '~', '`', '[', '\\'])
    }) && !line.first().is_some_and(|run| starts_a_block(&run.text))
}

fn starts_a_block(text: &str) -> bool {
    let text = text.trim_start();
    text.starts_with(['-', '+', '>'])
        || text
            .trim_start_matches(|c: char| c.is_ascii_digit())
            .starts_with(['.', ')'])
            && text.starts_with(|c: char| c.is_ascii_digit())
}

/// Formatting that Markdown can say: whitespace at the edge of bold text is not bold.
pub(super) fn settle(line: &[DraftText]) -> Vec<DraftText> {
    trim_marks(line, |edge, _| edge.is_whitespace())
}

/// Bold text cannot end in punctuation right before a letter, as in `**Note:**this`, so its
/// punctuation there is not bold.
fn off_punctuation(line: &[DraftText]) -> Vec<DraftText> {
    let trimmed = trim_marks(line, |edge, outside| {
        !edge.is_alphanumeric() && outside.is_some_and(|c| !c.is_whitespace())
    });
    settle(&trimmed)
}

/// Takes the marks off characters at the edges of formatted text. `trims` decides by such a
/// character and the one outside the marks beside it.
fn trim_marks(line: &[DraftText], trims: impl Fn(char, Option<char>) -> bool) -> Vec<DraftText> {
    let mut characters: Vec<(char, DraftStyle)> = line
        .iter()
        .flat_map(|run| run.text.chars().map(|c| (c, run.style.clone())))
        .collect();
    let flags: [fn(&mut DraftStyle) -> &mut bool; 3] = [
        |style| &mut style.bold,
        |style| &mut style.italic,
        |style| &mut style.strike,
    ];
    for flag in flags {
        let mut index = 0;
        while index < characters.len() {
            if !*flag(&mut characters[index].1) {
                index += 1;
                continue;
            }
            let mut start = index;
            while index < characters.len() && *flag(&mut characters[index].1) {
                index += 1;
            }
            let mut end = index;
            while start < end {
                let outside = start.checked_sub(1).map(|before| characters[before].0);
                let (edge, style) = &mut characters[start];
                if style.code || !trims(*edge, outside) {
                    break;
                }
                *flag(style) = false;
                start += 1;
            }
            while start < end {
                let outside = characters.get(end).map(|after| after.0);
                let (edge, style) = &mut characters[end - 1];
                if style.code || !trims(*edge, outside) {
                    break;
                }
                *flag(style) = false;
                end -= 1;
            }
        }
    }
    let mut out = Vec::new();
    let mut buffer = [0; 4];
    for (character, style) in &characters {
        push_text(&mut out, character.encode_utf8(&mut buffer), style);
    }
    out
}

fn without_marks(line: &[DraftText]) -> Vec<DraftText> {
    let mut out = Vec::new();
    for run in line {
        let style = DraftStyle {
            code: run.style.code,
            href: run.style.href.clone(),
            ..DraftStyle::default()
        };
        push_text(&mut out, &run.text, &style);
    }
    out
}

/// A line's text inside the marks of its formatting. `escaped` decides, for each character of
/// the text by its place in it, whether it takes a backslash.
fn render(line: &[DraftText], escaped: &mut dyn FnMut(usize) -> bool) -> String {
    let mut out = String::new();
    let mut offset = 0;
    wrap(line, &[], &mut offset, escaped, &mut out);
    out
}

#[derive(Clone, Copy, PartialEq)]
enum Mark {
    Link,
    Bold,
    Italic,
    Strike,
}

impl Mark {
    const ALL: [Self; 4] = [Self::Link, Self::Bold, Self::Italic, Self::Strike];

    fn is_on(self, style: &DraftStyle) -> bool {
        match self {
            Self::Link => style.href.is_some(),
            Self::Bold => style.bold,
            Self::Italic => style.italic,
            Self::Strike => style.strike,
        }
    }

    /// How many runs from the first one on are inside one pair of these marks.
    fn extent(self, runs: &[DraftText]) -> usize {
        let first = &runs[0].style;
        let same = |run: &&DraftText| {
            self.is_on(&run.style) && (self != Self::Link || run.style.href == first.href)
        };
        runs.iter().take_while(same).count()
    }
}

/// Writes runs inside the marks not already open, the mark that reaches furthest outermost.
fn wrap(
    runs: &[DraftText],
    open: &[Mark],
    offset: &mut usize,
    escaped: &mut dyn FnMut(usize) -> bool,
    out: &mut String,
) {
    let mut index = 0;
    while index < runs.len() {
        let rest = &runs[index..];
        let mark = Mark::ALL
            .into_iter()
            .filter(|mark| !open.contains(mark))
            .map(|mark| (mark.extent(rest), mark))
            .rev()
            .max_by_key(|(extent, _)| *extent)
            .filter(|(extent, _)| *extent > 0);
        let Some((extent, mark)) = mark else {
            let run = &rest[0];
            if run.style.code {
                *offset += run.text.len();
                out.push_str(&code_span(&run.text));
            } else {
                for character in run.text.chars() {
                    if escaped(*offset) {
                        out.push('\\');
                    }
                    out.push(character);
                    *offset += character.len_utf8();
                }
            }
            index += 1;
            continue;
        };
        let (before, after) = match mark {
            Mark::Link => {
                let href = rest[0].style.href.as_deref().unwrap_or_default();
                let destination = crate::write::destination(href);
                ("[".to_owned(), format!("]({destination})"))
            }
            Mark::Bold => ("**".to_owned(), "**".to_owned()),
            Mark::Italic => ("*".to_owned(), "*".to_owned()),
            Mark::Strike => ("~~".to_owned(), "~~".to_owned()),
        };
        out.push_str(&before);
        let open: Vec<_> = open.iter().copied().chain([mark]).collect();
        wrap(&rest[..extent], &open, offset, escaped, out);
        out.push_str(&after);
        index += extent;
    }
}

fn code_span(code: &str) -> String {
    let longest = code.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    // The shortest run of backticks the code does not hold.
    let length = (1..=longest + 1)
        .find(|length| !code.split(|c| c != '`').any(|run| run.len() == *length))
        .unwrap_or(1);
    let fence = "`".repeat(length);
    let spaced = code.starts_with(' ') && code.ends_with(' ') && !code.trim().is_empty();
    let pad = if spaced || code.starts_with('`') || code.ends_with('`') {
        " "
    } else {
        ""
    };
    format!("{fence}{pad}{code}{pad}{fence}")
}

/// Writes lines with the fewest backslashes that keep their text from reading as formatting.
/// None when Markdown cannot say their formatting.
fn escape(lines: &[Vec<DraftText>], place: Place) -> Option<Vec<String>> {
    Escaping::new(lines, place).solve()
}

struct Escaping<'l> {
    lines: &'l [Vec<DraftText>],
    place: Place,
    /// Each character that may take a backslash: its line, its place in the line's text, itself.
    candidates: Vec<(usize, usize, char)>,
}

impl<'l> Escaping<'l> {
    fn new(lines: &'l [Vec<DraftText>], place: Place) -> Self {
        let mut candidates = Vec::new();
        for (index, line) in lines.iter().enumerate() {
            let text: String = line.iter().map(|run| run.text.as_str()).collect();
            let start = text.len() - text.trim_start().len();
            let digits = text[start..].bytes().take_while(u8::is_ascii_digit).count();
            let mut offset = 0;
            for run in line {
                for character in run.text.chars() {
                    let opens = offset == start && matches!(character, '-' | '+' | '>')
                        || offset == start + digits && digits > 0 && matches!(character, '.' | ')');
                    let formats = matches!(
                        character,
                        '\\' | '*' | '_' | '~' | '`' | '[' | ']' | '!' | '<' | '&'
                    );
                    if !run.style.code && (opens || formats) {
                        candidates.push((index, offset, character));
                    }
                    offset += character.len_utf8();
                }
            }
        }
        Self {
            lines,
            place,
            candidates,
        }
    }

    fn render(&self, escaped: &[bool]) -> Vec<String> {
        let mut next = 0;
        self.lines
            .iter()
            .enumerate()
            .map(|(index, line)| {
                render(line, &mut |offset| {
                    let own = self
                        .candidates
                        .get(next)
                        .is_some_and(|(line, at, _)| *line == index && *at == offset);
                    next += usize::from(own);
                    own && escaped[next - 1]
                })
            })
            .collect()
    }

    /// Whether the text says the lines when every escape in it is taken as one.
    fn decodes(&self, escaped: &[bool]) -> bool {
        let source = self.render(escaped).join("\n");
        !(self.place == Place::Item && starts_with_checkbox(&source))
            && is_text(&read_escapes(&source, self.place), self.lines)
    }

    fn solve(&self) -> Option<Vec<String>> {
        let mut escaped = vec![true; self.candidates.len()];
        if !self.decodes(&escaped) {
            return None;
        }
        // Most characters need none of their backslashes, so try each character as a whole. A
        // bracket is best escaped where it opens, so closing ones go first.
        let mut characters: Vec<_> = self.candidates.iter().map(|(_, _, c)| *c).collect();
        characters.sort_unstable_by_key(|c| (*c != ']', *c));
        characters.dedup();
        for character in characters {
            self.attempt(&mut escaped, |(_, _, c)| *c == character);
        }
        // Which backslashes are left depends on where the search starts, so start at both ends.
        let count = |escaped: &[bool]| escaped.iter().filter(|escaped| **escaped).count();
        [self.fewest(&escaped, true), self.fewest(&escaped, false)]
            .into_iter()
            .flatten()
            .min_by_key(|escaped| count(escaped))
            .or_else(|| self.search(&escaped))
            .map(|escaped| self.render(&escaped))
    }

    fn fewest(&self, escaped: &[bool], from_end: bool) -> Option<Vec<bool>> {
        let mut escaped = escaped.to_vec();
        let mut order: Vec<_> = (0..escaped.len()).filter(|index| escaped[*index]).collect();
        if from_end {
            order.reverse();
        }
        for index in order {
            let own = self.candidates[index];
            self.attempt(&mut escaped, |candidate| *candidate == own);
        }
        // A backslash is text where it escapes nothing, so it needs none before it there.
        for index in 0..escaped.len() {
            if escaped[index] && self.candidates[index].2 == '\\' {
                escaped[index] = false;
                if !self.shows(&escaped) {
                    escaped[index] = true;
                }
            }
        }
        self.shows(&escaped).then_some(escaped)
    }

    /// Tries the backslashes in every combination, for text where taking them out one by one
    /// gets stuck because two only matter together. Rare, so it tries only a few characters.
    fn search(&self, escaped: &[bool]) -> Option<Vec<bool>> {
        const MOST: usize = 9;
        let choices: Vec<_> = (0..escaped.len()).filter(|index| escaped[*index]).collect();
        let (choices, kept) = choices.split_at(choices.len().min(MOST));
        (0..1_u32 << choices.len())
            .map(|chosen| {
                let mut escaped = vec![false; escaped.len()];
                for (bit, index) in choices.iter().enumerate() {
                    escaped[*index] = chosen >> bit & 1 == 1;
                }
                for index in kept {
                    escaped[*index] = true;
                }
                (chosen.count_ones(), escaped)
            })
            .filter(|(_, escaped)| self.shows(escaped))
            .min_by_key(|(count, _)| *count)
            .map(|(_, escaped)| escaped)
    }

    fn attempt(&self, escaped: &mut Vec<bool>, bare: impl Fn(&(usize, usize, char)) -> bool) {
        let mut fewer = escaped.clone();
        for (escaped, candidate) in fewer.iter_mut().zip(&self.candidates) {
            *escaped &= !bare(candidate);
        }
        if fewer != *escaped && self.decodes(&fewer) {
            *escaped = fewer;
        }
    }

    fn shows(&self, escaped: &[bool]) -> bool {
        shows(&self.render(escaped).join("\n"), self.lines, self.place)
    }
}
