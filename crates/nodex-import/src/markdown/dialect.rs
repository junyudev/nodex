use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::LazyLock;

use comrak::{Arena, Options, nodes::NodeValue, parse_document};
use nodex_markdown::{Block, BlockKind, Inline, LineBreaks, ReadOptions};
use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use crate::{NoticeCode, body};

#[derive(Clone, Debug)]
pub(crate) struct Wiki {
    pub target: String,
    pub label: Option<String>,
    pub embed: bool,
    pub literal: String,
}

impl Wiki {
    pub fn parse(literal: &str) -> Option<Self> {
        let (embed, rest) = literal
            .strip_prefix('!')
            .map_or((false, literal), |s| (true, s));
        let contents = rest.strip_prefix("[[")?.strip_suffix("]]")?;
        let (target, label) = contents
            .split_once('|')
            .map_or((contents, None), |(target, label)| {
                (target, Some(label.to_owned()))
            });
        (!target.trim().is_empty()).then(|| Self {
            target: target.trim().into(),
            label,
            embed,
            literal: literal.into(),
        })
    }
}

#[derive(Clone, Debug)]
pub(crate) enum Token {
    Wiki {
        link: Wiki,
        standalone: bool,
    },
    Highlight,
    Anchor(String),
    Callout {
        icon: &'static str,
        default_title: String,
    },
    Footnote(usize),
}

pub(crate) struct Parsed {
    pub blocks: Vec<Block>,
    pub tokens: Vec<Token>,
    pub prefix: String,
    /// Link fragment to canonical anchor key. Multiple fragments can name a single Block.
    pub anchors: BTreeMap<String, String>,
    /// Canonical keys by Block preorder index.
    pub anchor_blocks: BTreeMap<usize, String>,
}

pub(crate) type Issues = Vec<(NoticeCode, Option<String>)>;

static DIALECT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!?(?:\[\[[^\[\]\n]+\]\])|==|\[![\w-]+\][+-]?|\^[a-zA-Z0-9-]+|\[\^[^\[\]\s]+\]")
        .expect("fixed Markdown dialect pattern")
});

static FOOTNOTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^ {0,3}\[\^([^\[\]\s]+)\]:[ \t]*(.*)$").expect("fixed footnote pattern")
});

pub(crate) fn read(source: &str, issues: &mut Issues) -> Parsed {
    let source = strip_comments(source);
    let mut footnotes = Footnotes::default();
    let (prose, definitions) = footnotes.extract(&source);
    if !definitions.is_empty() {
        issues.push((NoticeCode::Footnotes, None));
    }
    let mut parsed = Parsed {
        blocks: Vec::new(),
        tokens: Vec::new(),
        prefix: unused_prefix(&source),
        anchors: BTreeMap::new(),
        anchor_blocks: BTreeMap::new(),
    };
    let prepared = parsed.capture(&prose, &mut footnotes, issues);
    let definition_order = std::mem::take(&mut footnotes.definition_order);
    for name in &definition_order {
        footnotes.number(name);
    }
    let mut footer = String::new();
    if !definitions.is_empty() {
        footer.push_str("## Footnotes\n\n");
    }
    let reference_order = std::mem::take(&mut footnotes.reference_order);
    for (index, name) in reference_order.iter().enumerate() {
        let Some(definition) = definitions.get(name) else {
            continue;
        };
        let definition = parsed.capture(definition, &mut footnotes, issues);
        let marker = format!("{}. ", index + 1);
        for (line_index, line) in definition.lines().enumerate() {
            if line_index == 0 {
                footer.push_str(&marker);
            } else {
                footer.push_str(&" ".repeat(marker.len()));
            }
            footer.push_str(line);
            footer.push('\n');
        }
        if definition.is_empty() {
            footer.push_str(&marker);
            footer.push('\n');
        }
    }

    // Soft breaks carry the original line boundaries needed by callout titles and embeds.
    // Plain Markdown without dialect syntax uses the codec's ordinary document policy.
    let mut options = ReadOptions::DOCUMENT;
    if parsed.tokens.iter().any(|token| {
        matches!(
            token,
            Token::Callout { .. }
                | Token::Wiki {
                    link: Wiki { embed: true, .. },
                    standalone: true
                }
        )
    }) {
        options.line_breaks = LineBreaks::Comment;
    }
    let read = nodex_markdown::read(&prepared, options).and_then(|mut blocks| {
        if !footer.is_empty() {
            if blocks.as_slice() == [Block::empty_paragraph()] {
                blocks.clear();
            }
            blocks.extend(nodex_markdown::read(&footer, options)?);
        }
        Ok(blocks)
    });
    parsed.blocks = read.unwrap_or_else(|error| {
        issues.push((NoticeCode::UnsupportedBlock, Some(error.to_string())));
        parsed.tokens.clear();
        vec![body::paragraph(vec![body::text(source.as_ref())])]
    });
    let mut index = 0;
    collect_anchors(
        &parsed.blocks,
        &parsed.prefix,
        &parsed.tokens,
        &mut parsed.anchors,
        &mut parsed.anchor_blocks,
        &mut HashMap::new(),
        &mut index,
    );
    parsed
}

fn unused_prefix(source: &str) -> String {
    let used = source
        .match_indices('\u{e000}')
        .filter_map(|(start, marker)| {
            let rest = &source[start + marker.len()..];
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            (rest.as_bytes().get(digits) == Some(&b':'))
                .then(|| rest[..digits].parse::<usize>().ok())
                .flatten()
        })
        .collect::<HashSet<_>>();
    let next = (0..)
        .find(|nonce| !used.contains(nonce))
        .expect("finite set");
    format!("\u{e000}{next}:")
}

/// Comrak distinguishes fenced and indented code, nested fences, and arbitrary-length code
/// spans before the dialect scanner sees any markers.
fn protected(source: &str, mut code_language: impl FnMut(&str)) -> Vec<Range<usize>> {
    let arena = Arena::new();
    let mut options = Options::default();
    options.render.sourcepos = true;
    let root = parse_document(&arena, source, &options);
    let mut offsets = vec![0];
    offsets.extend(source.match_indices('\n').map(|(index, _)| index + 1));
    let mut ranges = Vec::new();
    for node in root.descendants() {
        let data = node.data.borrow();
        let pos = data.sourcepos;
        let Some(&start) = offsets.get(pos.start.line.saturating_sub(1)) else {
            continue;
        };
        let Some(&end) = offsets.get(pos.end.line.saturating_sub(1)) else {
            continue;
        };
        let range = match &data.value {
            NodeValue::CodeBlock(code) => {
                code_language(code.info.split_whitespace().next().unwrap_or_default());
                start..offsets.get(pos.end.line).copied().unwrap_or(source.len())
            }
            NodeValue::HtmlBlock(_) => {
                start..offsets.get(pos.end.line).copied().unwrap_or(source.len())
            }
            NodeValue::Code(_) => start + pos.start.column.saturating_sub(1)..end + pos.end.column,
            _ => continue,
        };
        if source.get(range.clone()).is_some() {
            ranges.push(range);
        }
    }
    ranges.sort_unstable_by_key(|range| range.start);
    ranges
}

fn contains(ranges: &[Range<usize>], offset: usize) -> bool {
    let index = ranges.partition_point(|range| range.start <= offset);
    index > 0 && ranges[index - 1].contains(&offset)
}

fn strip_comments(source: &str) -> Cow<'_, str> {
    if !source.contains("%%") {
        return Cow::Borrowed(source);
    }
    let ranges = protected(source, |_| {});
    let mut markers = source
        .match_indices("%%")
        .map(|(offset, _)| offset)
        .filter(|offset| !escaped(source, *offset));
    let mut stripped = String::new();
    let mut cursor = 0;
    while let Some(start) = markers.next() {
        if contains(&ranges, start) {
            continue;
        }
        let Some(end) = markers.next() else { break };
        stripped.push_str(&source[cursor..start]);
        cursor = end + 2;
    }
    if cursor == 0 {
        return Cow::Borrowed(source);
    }
    stripped.push_str(&source[cursor..]);
    Cow::Owned(stripped)
}

#[derive(Default)]
struct Footnotes {
    known: HashSet<String>,
    definition_order: Vec<String>,
    reference_order: Vec<String>,
    numbers: HashMap<String, usize>,
}

impl Footnotes {
    fn extract(&mut self, source: &str) -> (String, BTreeMap<String, String>) {
        if !source.contains("[^") {
            return (source.into(), BTreeMap::new());
        }
        let protected = protected(source, |_| {});
        let mut definitions = BTreeMap::new();
        let mut prose = String::new();
        let mut offset = 0;
        let mut lines = source.split_inclusive('\n').peekable();
        while let Some(line) = lines.next() {
            let start = offset;
            offset += line.len();
            let Some(captures) = FOOTNOTE
                .captures(line.trim_end_matches('\n'))
                .filter(|_| !contains(&protected, start + line.len() - line.trim_start().len()))
            else {
                prose.push_str(line);
                continue;
            };
            let name = folded(&captures[1]);
            let mut body = captures[2].to_owned();
            while let Some(&next) = lines.peek() {
                let continuation = next
                    .strip_prefix("    ")
                    .or_else(|| next.strip_prefix('\t'));
                // A blank line belongs to the definition only if followed by a continuation.
                let Some(value) = continuation else {
                    if next.trim().is_empty() {
                        let mut following = lines.clone();
                        following.next();
                        if following
                            .next()
                            .is_some_and(|line| line.starts_with("    ") || line.starts_with('\t'))
                        {
                            body.push('\n');
                            offset += next.len();
                            lines.next();
                            continue;
                        }
                    }
                    break;
                };
                body.push('\n');
                body.push_str(value.trim_end_matches('\n'));
                offset += next.len();
                lines.next();
            }
            if let Some(previous) = definitions.insert(name.clone(), body) {
                // Keep duplicate definitions without renumbering their references.
                let current = definitions
                    .get_mut(&name)
                    .expect("definition just inserted");
                *current = format!("{previous}\n\n{current}");
            } else {
                self.known.insert(name.clone());
                self.definition_order.push(name);
            }
            prose.push('\n');
        }
        (prose, definitions)
    }

    fn number(&mut self, name: &str) -> usize {
        *self.numbers.entry(name.into()).or_insert_with(|| {
            self.reference_order.push(name.into());
            self.reference_order.len()
        })
    }
}

impl Parsed {
    fn capture(&mut self, source: &str, footnotes: &mut Footnotes, issues: &mut Issues) -> String {
        if !source.contains(['`', '~']) && !DIALECT.is_match(source) {
            return source.to_owned();
        }
        let ranges = protected(source, |language| {
            let language = language.to_ascii_lowercase();
            if matches!(language.as_str(), "dataview" | "dataviewjs" | "tasks") {
                issues.push((NoticeCode::LiveQuery, Some(language)));
            }
        });
        let mut out = String::new();
        let mut cursor = 0;
        let mut highlight_open = None;
        let mut line_start = 0;
        let mut line_end = source.find('\n').unwrap_or(source.len());
        for hit in DIALECT.find_iter(source) {
            let start = hit.start();
            let end = hit.end();
            if contains(&ranges, start) || escaped(source, start) {
                continue;
            }
            let literal = hit.as_str();
            while line_end < start {
                line_start = line_end + 1;
                line_end = source[line_start..]
                    .find('\n')
                    .map_or(source.len(), |offset| line_start + offset);
                highlight_open = None;
            }
            let line_tail = &source[end..line_end];
            let line_head = &source[line_start..start];
            let token = if let Some(name) = literal
                .strip_prefix("[^")
                .and_then(|name| name.strip_suffix(']'))
            {
                let name = folded(name);
                if !footnotes.known.contains(&name) {
                    continue;
                }
                Token::Footnote(footnotes.number(&name))
            } else if literal == "==" {
                if let Some((open_end, output_start)) = highlight_open.take()
                    && open_end < start
                {
                    // Pair only actual dialect tokens. A delimiter inside a wikilink
                    // or literal code cannot close the highlight.
                    let open = self.capture_token(Token::Highlight);
                    out.replace_range(output_start..output_start + 2, &open);
                } else {
                    out.push_str(&source[cursor..end]);
                    highlight_open = Some((end, out.len() - 2));
                    cursor = end;
                    continue;
                }
                Token::Highlight
            } else if literal.starts_with('^') {
                if !line_tail.trim().is_empty()
                    || !line_head
                        .chars()
                        .next_back()
                        .is_none_or(char::is_whitespace)
                {
                    continue;
                }
                Token::Anchor(literal.into())
            } else if let Some(kind) = literal.strip_prefix("[!") {
                let prefix = line_head.trim_end();
                if !prefix.ends_with('>') {
                    continue;
                }
                let Some((kind, _)) = kind.split_once(']') else {
                    continue;
                };
                let kind = kind.to_ascii_lowercase();
                let mut chars = kind.chars();
                let default_title = chars.next().map_or_else(String::new, |first| {
                    first.to_uppercase().collect::<String>() + chars.as_str()
                });
                Token::Callout {
                    icon: callout_icon(&kind),
                    default_title,
                }
            } else if let Some(link) = Wiki::parse(literal) {
                Token::Wiki {
                    link,
                    standalone: line_tail.trim().is_empty()
                        && line_head
                            .trim_matches(|c: char| c.is_whitespace() || c == '>')
                            .is_empty(),
                }
            } else {
                continue;
            };
            out.push_str(&source[cursor..start]);
            out.push_str(&self.capture_token(token));
            cursor = end;
        }
        out.push_str(&source[cursor..]);
        out
    }

    fn capture_token(&mut self, token: Token) -> String {
        let id = self.tokens.len();
        self.tokens.push(token);
        format!("{}{id}\u{e001}", self.prefix)
    }
}

pub(crate) fn escaped(source: &str, at: usize) -> bool {
    source.as_bytes()[..at]
        .iter()
        .rev()
        .take_while(|&&b| b == b'\\')
        .count()
        % 2
        == 1
}

pub(crate) fn marker<'a>(
    text: &str,
    prefix: &str,
    tokens: &'a [Token],
) -> Option<(usize, usize, &'a Token)> {
    let start = text.find(prefix)?;
    let (id, _) = text[start + prefix.len()..].split_once('\u{e001}')?;
    Some((
        start,
        start + prefix.len() + id.len() + '\u{e001}'.len_utf8(),
        tokens.get(id.parse::<usize>().ok()?)?,
    ))
}

pub(crate) fn folded(value: &str) -> String {
    value.nfc().flat_map(char::to_lowercase).nfc().collect()
}

pub(crate) fn heading_slug(heading: &str) -> String {
    folded(heading.trim())
        .chars()
        .filter_map(|c| match c {
            c if c.is_whitespace() => Some('-'),
            c if c.is_alphanumeric()
                || c == '-'
                || c == '_'
                || unicode_normalization::char::is_combining_mark(c) =>
            {
                Some(c)
            }
            _ => None,
        })
        .collect()
}

fn collect_anchors(
    blocks: &[Block],
    prefix: &str,
    tokens: &[Token],
    anchors: &mut BTreeMap<String, String>,
    slots: &mut BTreeMap<usize, String>,
    suffixes: &mut HashMap<String, usize>,
    index: &mut usize,
) {
    for block in blocks {
        let at = *index;
        *index += 1;
        let mut explicit = None;
        let mut title = String::new();
        for inline in block.text().unwrap_or_default() {
            match inline {
                Inline::Text { text, style } if !style.code => {
                    let mut rest = text.as_str();
                    while let Some((start, end, token)) = marker(rest, prefix, tokens) {
                        title.push_str(&rest[..start]);
                        match token {
                            Token::Anchor(key) => explicit = Some(key.as_str()),
                            Token::Wiki { link, .. } => {
                                title.push_str(link.label.as_deref().unwrap_or(&link.target))
                            }
                            _ => {}
                        }
                        rest = &rest[end..];
                    }
                    title.push_str(rest);
                }
                Inline::Text { text, .. } => title.push_str(text),
                Inline::Link { content, .. } => {
                    for run in content {
                        title.push_str(&run.text);
                    }
                }
                _ => {}
            }
        }
        let mut names = Vec::new();
        if let Some(key) = explicit {
            names.push(key.to_owned());
        }
        if matches!(block.kind, BlockKind::Heading { .. }) {
            let slug = heading_slug(&title);
            if !slug.is_empty() {
                let mut name = slug.clone();
                let suffix = suffixes.entry(slug.clone()).or_insert(1);
                while anchors.contains_key(&name) {
                    name = format!("{slug}-{suffix}");
                    *suffix += 1;
                }
                names.push(name);
            }
        }
        if let Some(key) = names
            .iter()
            .find(|name| !anchors.contains_key(*name))
            .cloned()
        {
            for name in names {
                anchors.entry(name).or_insert_with(|| key.clone());
            }
            slots.insert(at, key);
        }
        collect_anchors(
            &block.children,
            prefix,
            tokens,
            anchors,
            slots,
            suffixes,
            index,
        );
    }
}

fn callout_icon(kind: &str) -> &'static str {
    match kind {
        "note" | "info" => "ℹ️",
        "tip" | "hint" | "important" => "💡",
        "success" | "check" | "done" => "✅",
        "question" | "help" | "faq" => "❓",
        "warning" | "caution" | "attention" => "⚠️",
        "failure" | "fail" | "missing" => "❌",
        "danger" | "error" => "🛑",
        "bug" => "🐛",
        "example" => "📋",
        "quote" | "cite" => "💬",
        "abstract" | "summary" | "tldr" => "📄",
        "todo" => "☑️",
        _ => "📌",
    }
}
