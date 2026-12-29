use super::*;

fn plain(text: &str) -> DraftText {
    DraftText {
        text: text.into(),
        style: DraftStyle::default(),
    }
}

fn styled(text: &str, set: impl Fn(&mut DraftStyle)) -> DraftText {
    let mut run = plain(text);
    set(&mut run.style);
    run
}

fn line(content: impl IntoIterator<Item = DraftText>) -> DraftBlock {
    DraftBlock::line(content.into_iter().collect())
}

fn text(text: &str) -> DraftBlock {
    line((!text.is_empty()).then(|| plain(text)))
}

/// A draft in a few words: lines as they show, with the formatting named around them.
fn outline(blocks: &[DraftBlock]) -> String {
    let lines: Vec<_> = blocks.iter().flat_map(block_outline).collect();
    lines.join("\n")
}

fn block_outline(block: &DraftBlock) -> Vec<String> {
    match &block.kind {
        DraftKind::Line { content } => vec![
            content
                .iter()
                .map(|run| {
                    let mut names = String::new();
                    names.push_str(if run.style.bold { "b" } else { "" });
                    names.push_str(if run.style.italic { "i" } else { "" });
                    names.push_str(if run.style.strike { "s" } else { "" });
                    names.push_str(if run.style.code { "c" } else { "" });
                    if let Some(href) = &run.style.href {
                        names.push_str(&format!("→{href}"));
                    }
                    if names.is_empty() {
                        run.text.clone()
                    } else {
                        format!("⟨{names}:{}⟩", run.text)
                    }
                })
                .collect(),
        ],
        DraftKind::Code { info, text } => vec![format!("code({info}) {text:?}")],
        DraftKind::Quote { blocks } => indented("❯ ", blocks),
        DraftKind::List { start, items } => items
            .iter()
            .enumerate()
            .flat_map(|(index, item)| {
                let marker =
                    start.map_or("•".into(), |start| format!("{}.", start as usize + index));
                let checkbox = match item.checked {
                    Some(true) => " ☑",
                    Some(false) => " ☐",
                    None => "",
                };
                let mut lines = indented("  ", &item.blocks);
                lines[0] = format!("{marker}{checkbox} {}", lines[0].trim_start());
                lines
            })
            .collect(),
    }
}

fn indented(prefix: &str, blocks: &[DraftBlock]) -> Vec<String> {
    let lines = blocks.iter().flat_map(block_outline);
    lines.map(|line| format!("{prefix}{line}")).collect()
}

fn without_sources(blocks: &[DraftBlock]) -> Vec<DraftBlock> {
    let mut blocks = blocks.to_vec();
    for block in &mut blocks {
        block.source = None;
    }
    blocks
}

#[test]
fn a_draft_shows_its_formatting_and_keeps_the_rest_as_source() {
    for (source, shown) in [
        ("**b** *i* ~~s~~ `c`", "⟨b:b⟩ ⟨i:i⟩ ⟨s:s⟩ ⟨c:c⟩"),
        ("__init__.py _i_ *a __b__*", "__init__.py _i_ ⟨i:a __b__⟩"),
        ("***both*** **a *b* c**", "⟨bi:both⟩ ⟨b:a ⟩⟨bi:b⟩⟨b: c⟩"),
        (
            "[a **b**](https://x.y) https://x.y [a](b \"t\")",
            "⟨→https://x.y:a ⟩⟨b→https://x.y:b⟩ https://x.y [a](b \"t\")",
        ),
        (
            "中文**加粗**后面。\u{1F600} *x*",
            "中文⟨b:加粗⟩后面。\u{1F600} ⟨i:x⟩",
        ),
        ("one\n\n\ntwo", "one\n\n\ntwo"),
        ("one *a\nb* two", "one ⟨i:a⟩\n⟨i:b⟩ two"),
        ("- a\n  - b\n- [x] c\n- [ ] d", "• a\n  • b\n• ☑ c\n• ☐ d"),
        ("3. a\n4. b\n   more", "3. a\n4. b\n  more"),
        ("> a\n> **b**\nlazy", "❯ a\n❯ ⟨b:b⟩\n❯ lazy"),
        ("```ts x\na\n\n  b\n```", "code(ts x) \"a\\n\\n  b\""),
        // Blank lines Markdown needs are not part of the draft; others are.
        ("- a\n\nb", "• a\nb"),
        ("- a\n\n\nb", "• a\n\nb"),
        ("a\n\n- b", "a\n\n• b"),
        ("a\n\n2. b", "a\n2. b"),
        ("- a\n\n- b", "• a\n\n• b"),
        ("1. a\n\n\n1. b\n1. c", "1. a\n\n\n2. b\n3. c"),
        // Everything a draft does not draw is source, with the formatting inside it.
        ("# T **b**", "# T ⟨b:b⟩"),
        (
            "| a | **b** |\n| --- | --- |\n| c\\|d | `e` |",
            "| a | ⟨b:b⟩ |\n| --- | --- |\n| c\\|d | ⟨c:e⟩ |",
        ),
        ("$$a *b* c$$ and *d*", "$$a *b* c$$ and ⟨i:d⟩"),
        ("$$\na *b* c\n$$", "$$\na *b* c\n$$"),
        (
            "a\n---\n![x](y) <b>k</b> &amp; <https://a.b>",
            "a\n---\n![x](y) <b>k</b> &amp; <https://a.b>",
        ),
        (
            ":::toggle[T]\n  - a\n:::\n- b",
            ":::toggle[T]\n  - a\n:::\n• b",
        ),
        (
            ":span[a **b**]{underline} *c*",
            ":span[a ⟨b:b⟩]{underline} ⟨i:c⟩",
        ),
        (":::note **b**", ":::note ⟨b:b⟩"),
        ("> [!NOTE]\n> *a*", "❯ [!NOTE]\n❯ ⟨i:a⟩"),
        ("a\n\n    code *x*\n\tb", "a\n\n    code *x*\n\tb"),
        ("  a\n   b", "  a\n   b"),
        // A backslash that keeps text from formatting is not shown. Any other is text.
        ("\\*a\\* \\_b\\_", "*a* \\_b\\_"),
        ("\\d+\\.\\d+ C:\\\\tmp\\_x", "\\d+\\.\\d+ C:\\\\tmp\\_x"),
        ("1986\\. A year\n\\- a", "1986. A year\n- a"),
        ("- \\[ ] a", "• [ ] a"),
        ("\\# a", "\\# a"),
    ] {
        assert_eq!(outline(&read(source)), shown, "{source:?}");
    }
}

#[test]
fn a_draft_is_written_with_only_the_backslashes_it_needs() {
    for (blocks, written) in [
        (
            vec![text("__init__.py and snake_case")],
            "__init__.py and snake_case",
        ),
        (
            vec![text("src/**/*.ts, a * b, 2*3*4")],
            "src/**/*.ts, a * b, 2\\*3\\*4",
        ),
        (
            vec![text("\\d+\\.\\d+ $HOME <div> &amp; # x")],
            "\\d+\\.\\d+ $HOME <div> &amp; # x",
        ),
        (
            vec![text("- a"), text("> b"), text("1. c"), text("# d")],
            "\\- a\n\\> b\n1\\. c\n# d",
        ),
        (vec![text("```")], "\\```"),
        (vec![text("[a](b) ![c](d)")], "\\[a](b) ![c](d)"),
        (vec![text("a `b"), text("c` d")], "a \\`b\nc` d"),
        (
            vec![line([styled("a ", |s| s.bold = true), plain("b")])],
            "**a** b",
        ),
        (vec![line([styled("a`b", |s| s.code = true)])], "``a`b``"),
        (
            vec![line([
                styled("a", |s| s.bold = true),
                styled("b", |s| s.italic = true),
            ])],
            "**a***b*",
        ),
        (
            vec![line([styled("x (y)", |s| {
                s.href = Some("https://a.b/(c".into())
            })])],
            "[x (y)](<https://a.b/(c>)",
        ),
        // Markdown cannot end bold text in punctuation before a letter.
        (
            vec![line([styled("Note:", |s| s.bold = true), plain("x")])],
            "**Note**:x",
        ),
    ] {
        assert_eq!(write(&blocks), written, "{}", outline(&blocks));
    }
}

/// A small generator of drafts and texts, repeatable from its seed.
struct Random(u64);

impl Random {
    fn below(&mut self, count: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as usize % count
    }

    fn pick<'a>(&mut self, options: &[&'a str]) -> &'a str {
        options[self.below(options.len())]
    }

    fn words(&mut self, options: &[&str], most: usize) -> String {
        let count = self.below(most + 1);
        (0..count).map(|_| self.pick(options)).collect()
    }

    fn line(&mut self, nested: bool) -> DraftBlock {
        const WORDS: &[&str] = &[
            "a", "b", " ", " ", "*", "**", "_", "__", "~", "~~", "`", "[", "]", "](", "(", ")",
            "\\", "- ", "1. ", "> ", "# ", "+", "!", ".", ":", "中", "，", "|", "x_y", "[ ] ", "#",
        ];
        let mut content = Vec::new();
        for _ in 0..self.below(4) {
            let mut style = DraftStyle::default();
            match self.below(9) {
                0 | 1 => style.bold = true,
                2 => style.italic = true,
                3 => style.strike = true,
                4 => style.code = true,
                5 => style.href = Some("https://a.b/c_d".into()),
                _ => {}
            }
            let text = self.words(WORDS, 5);
            push_text(&mut content, &text, &style);
        }
        let mut content = write::settle(&content);
        // Indentation in a list or a quote is nesting, not text.
        while nested && content.first().is_some_and(|run| run.text.starts_with(' ')) {
            content[0].text.remove(0);
            if content[0].text.is_empty() {
                content.remove(0);
            }
        }
        DraftBlock::line(content)
    }

    fn blocks(&mut self, depth: usize) -> Vec<DraftBlock> {
        let mut out: Vec<DraftBlock> = Vec::new();
        for _ in 0..=self.below(4) {
            let kind = match self.below(8) {
                0 | 1 if depth < 3 => DraftKind::List {
                    start: (self.below(2) == 0).then(|| [1, 1, 2, 9][self.below(4)]),
                    items: (0..=self.below(2)).map(|_| self.item(depth)).collect(),
                },
                2 if depth < 3 => DraftKind::Quote {
                    blocks: self.blocks(depth + 1),
                },
                3 => DraftKind::Code {
                    info: self.pick(&["", "ts", "a b"]).into(),
                    text: self.words(&["a", "\n", "```", "- b", "  ", "*"], 5),
                },
                _ => self.line(depth > 0).kind,
            };
            out.push(DraftBlock::new(kind));
        }
        join_lists(&mut out);
        out
    }

    fn item(&mut self, depth: usize) -> DraftItem {
        let first = self.line(true);
        let blank = first.is_blank();
        let mut blocks = vec![if blank { text("") } else { first }];
        if self.below(3) == 0 {
            blocks.extend(self.blocks(depth + 1));
        }
        while blocks.len() > 1 && blocks.last().is_some_and(DraftBlock::is_blank) {
            blocks.pop();
        }
        while blank && blocks.get(1).is_some_and(DraftBlock::is_blank) {
            blocks.remove(1);
        }
        // A checkbox without text of its own has nothing under it.
        let bare = blank && blocks.len() > 1;
        DraftItem {
            checked: (!bare && self.below(4) == 0).then(|| self.below(2) == 0),
            blocks,
        }
    }
}

/// Neighboring lists of one kind are one list, and numbers go on after a blank line.
fn join_lists(blocks: &mut Vec<DraftBlock>) {
    let mut index = 1;
    while index < blocks.len() {
        let list = blocks[..index].iter().rposition(|block| !block.is_blank());
        let Some(list) = list else {
            index += 1;
            continue;
        };
        let (before, after) = blocks.split_at_mut(index);
        if let (
            DraftKind::List {
                start: first,
                items: before,
            },
            DraftKind::List { start, items },
        ) = (&mut before[list].kind, &mut after[0].kind)
            && first.is_some() == start.is_some()
        {
            *start = first.map(|first| first + before.len() as u32);
            if list + 1 == index {
                before.append(items);
                blocks.remove(index);
                continue;
            }
        }
        index += 1;
    }
}

/// Lines whose own Markdown reaches the lines around them, as indented code, the start of math
/// and the underline of a heading do, are source on purpose. A draft with one is not compared.
fn has_source_blocks(blocks: &[DraftBlock]) -> bool {
    blocks.iter().any(|block| match &block.kind {
        DraftKind::Line { .. } => {
            let line = block.plain();
            line.starts_with("    ") || matches!(line.trim(), "\\[" | "-")
        }
        DraftKind::Code { .. } => false,
        DraftKind::Quote { blocks } => has_source_blocks(blocks),
        DraftKind::List { items, .. } => items.iter().any(|item| has_source_blocks(&item.blocks)),
    })
}

#[test]
fn reading_what_was_written_shows_the_same_draft() {
    let rounds: u64 = std::env::var("DRAFT_ROUNDS").map_or(600, |n| n.parse().expect("a number"));
    let mut lost = 0;
    let mut failures = Vec::new();
    for seed in 1..=rounds {
        let blocks = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15)).blocks(0);
        if has_source_blocks(&blocks) {
            continue;
        }
        let written = write(&blocks);
        let shown = without_sources(&read(&written));
        if shown == blocks {
            continue;
        }
        // Where Markdown has no way to say the formatting, the text still stays.
        if words(&shown) == words(&blocks) {
            lost += 1;
            continue;
        }
        failures.push(format!(
            "seed {seed}\n--- draft\n{}\n--- written\n{written}\n--- read\n{}\n",
            outline(&blocks),
            outline(&shown)
        ));
    }
    assert!(
        failures.is_empty(),
        "{} of {rounds} drafts changed (lost formatting: {lost})\n{}",
        failures.len(),
        failures[..failures.len().min(6)].join("\n")
    );
    assert!(
        lost * 10 < rounds,
        "{lost} of {rounds} drafts lost formatting"
    );
}

/// Every character of a draft but its whitespace, without its formatting.
fn words(blocks: &[DraftBlock]) -> String {
    let mut out = String::new();
    for block in blocks {
        match &block.kind {
            DraftKind::Line { content } => {
                out.extend(content.iter().flat_map(|run| run.text.chars()));
            }
            DraftKind::Code { info, text } => out.extend([info.as_str(), text]),
            DraftKind::Quote { blocks } => out.push_str(&words(blocks)),
            DraftKind::List { items, .. } => {
                out.extend(items.iter().map(|item| words(&item.blocks)));
            }
        }
    }
    out.retain(|c| !c.is_whitespace());
    out
}

#[test]
fn text_that_was_not_edited_keeps_its_source() {
    const PIECES: &[&str] = &[
        "a",
        "b ",
        " ",
        "\n",
        "\n",
        "\n\n",
        "* ",
        "- ",
        "+ ",
        "1) ",
        "2. ",
        "> ",
        "**",
        "__",
        "*",
        "_",
        "~~",
        "~",
        "`",
        "``",
        "```",
        "\n```\n",
        "[a](b)",
        "[a](b \"t\")",
        "\\",
        "\\*",
        "$$",
        ":::toggle[x]\n",
        ":::",
        "| a | b |\n| - | - |\n",
        "    ",
        "\t",
        "# ",
        "---",
        "<div>",
        "<!--",
        "-->",
        "&amp;",
        "{color=\"red\"}",
        ":span[**x**]{underline}",
        "[ ] ",
        "[x] ",
        "中文",
        "\u{1F600}",
    ];
    for source in [
        "log /api/__v1__/x *id*=1 [t](u \"title\")\n~old~ __init__.py \\*a\\*",
        "* a\n* b\n\n1) c\n1) d\n\n~~~ts\nx\n~~~\n> q\nlazy\n\n## T *b*\n| a | *b* |\n|-|-|",
    ] {
        let mut blocks = read(source);
        assert_eq!(write(&blocks), source);
        blocks.insert(0, text("new"));
        assert_eq!(write(&blocks), format!("new\n{source}"));
    }
    for seed in 1..=800_u64 {
        let source = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15)).words(PIECES, 14);
        let blocks = read(&source);
        let written = write(&blocks);
        assert_eq!(
            outline(&read(&written)),
            outline(&blocks),
            "seed {seed}: {source:?} wrote {written:?}"
        );
        for block in &blocks {
            if let Some(own) = &block.source {
                assert!(source.contains(own.as_str()), "seed {seed}: {own:?}");
                // Formatting can reach across lines, so a line keeps its text among them.
                if !matches!(block.kind, DraftKind::Line { .. }) {
                    assert_eq!(write(std::slice::from_ref(block)), *own, "seed {seed}");
                }
            }
        }
    }
}
