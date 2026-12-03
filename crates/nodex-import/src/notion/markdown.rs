use nodex_markdown::{Block, BlockKind, Inline, ReadOptions};

use crate::{
    body,
    html::{self, Address, Resolver, Use},
};

pub(super) fn addresses(blocks: &[Block]) -> Vec<String> {
    let mut addresses = Vec::new();
    for block in blocks {
        if let Some(items) = content(&block.kind) {
            addresses.extend(items.iter().filter_map(|item| match item {
                Inline::Link { href, .. } => Some(href.clone()),
                _ => None,
            }));
        }
        addresses.extend(self::addresses(&block.children));
    }
    addresses
}

fn content(kind: &BlockKind) -> Option<&[Inline]> {
    match kind {
        BlockKind::Paragraph { text, .. }
        | BlockKind::Quote { text, .. }
        | BlockKind::Heading { text, .. }
        | BlockKind::Bullet { text, .. }
        | BlockKind::Numbered { text, .. }
        | BlockKind::Check { text, .. }
        | BlockKind::Toggle { text, .. }
        | BlockKind::Callout { text, .. } => Some(text),
        _ => None,
    }
}

pub(super) fn lower(
    text: &str,
    resolver: &mut impl Resolver,
) -> Result<Vec<Block>, nodex_markdown::ReadError> {
    // Notion uses HTML for callouts even in a Markdown export.
    let parts = html_parts(text);
    let mut blocks = Vec::new();
    for (part, is_html) in parts {
        if part.trim().is_empty() {
            continue;
        }
        if is_html {
            blocks.extend(html::fragment(part, resolver));
        } else {
            blocks.extend(rewrite(
                nodex_markdown::read(part, ReadOptions::DOCUMENT)?,
                resolver,
            ));
        }
    }
    Ok(blocks)
}

fn html_parts(text: &str) -> Vec<(&str, bool)> {
    let mut parts = Vec::new();
    let mut offset = 0;
    let mut start = 0;
    let mut fence: Option<(char, usize)> = None;
    for line in text.split_inclusive('\n') {
        let here = offset;
        offset += line.len();
        if here < start {
            continue;
        }
        let trimmed = line.trim_start();
        if let Some(marker) = trimmed.chars().next().filter(|ch| matches!(ch, '`' | '~')) {
            let count = trimmed.chars().take_while(|ch| *ch == marker).count();
            if count >= 3 {
                match fence {
                    Some((open, length))
                        if open == marker
                            && length <= count
                            && trimmed[count..].trim().is_empty() =>
                    {
                        fence = None
                    }
                    None => fence = Some((marker, count)),
                    _ => {}
                }
            }
        }
        if fence.is_some() {
            continue;
        }
        let Some(end_tag) = ["figure", "aside", "details"]
            .into_iter()
            .find(|tag| {
                trimmed
                    .strip_prefix('<')
                    .and_then(|rest| rest.strip_prefix(tag))
                    .is_some_and(|rest| rest.starts_with([' ', '>']))
            })
            .map(|tag| format!("</{tag}>"))
        else {
            continue;
        };
        let Some(end) = text[here..].find(&end_tag) else {
            continue;
        };
        let end = here + end + end_tag.len();
        parts.push((&text[start..here], false));
        parts.push((&text[here..end], true));
        start = end;
    }
    parts.push((&text[start..], false));
    parts
}

fn rewrite(blocks: Vec<Block>, resolver: &mut impl Resolver) -> Vec<Block> {
    blocks
        .into_iter()
        .filter_map(|mut block| {
            block.children = rewrite(block.children, resolver);
            match &mut block.kind {
                BlockKind::Paragraph { text, .. } => {
                    let stand_alone = matches!(text.as_slice(), [Inline::Link { .. }]);
                    rewrite_inline(
                        text,
                        resolver,
                        if stand_alone {
                            Use::PageBlock
                        } else {
                            Use::Link
                        },
                    );
                    if stand_alone && text.is_empty() && block.children.is_empty() {
                        return None;
                    }
                    if stand_alone && let [Inline::PageMention { page }] = text.as_slice() {
                        block.kind = BlockKind::PageRef { page: page.clone() };
                    }
                }
                BlockKind::Quote { text, .. }
                | BlockKind::Heading { text, .. }
                | BlockKind::Bullet { text, .. }
                | BlockKind::Numbered { text, .. }
                | BlockKind::Check { text, .. }
                | BlockKind::Toggle { text, .. }
                | BlockKind::Callout { text, .. }
                | BlockKind::Prompt { text, .. } => rewrite_inline(text, resolver, Use::Link),
                BlockKind::Table(table) => {
                    for cell in table.rows.iter_mut().flatten() {
                        rewrite_inline(&mut cell.text, resolver, Use::Link);
                    }
                }
                BlockKind::Image { url, caption, .. } => match resolver.resolve(url, Use::Image) {
                    Address::File { id, .. } => *url = body::file_url(&id),
                    Address::External(address) => *url = address,
                    _ => block.kind = body::paragraph(vec![body::text(caption.clone())]).kind,
                },
                // Markdown from another app does not get to create owning Blocks.
                BlockKind::Page | BlockKind::Database | BlockKind::Canvas => {
                    resolver.notice(
                        crate::NoticeCode::UnsupportedBlock,
                        Some("Owning block directive"),
                    );
                    block.kind = body::paragraph(Vec::new()).kind;
                    block.id = None;
                }
                _ => {}
            }
            Some(block)
        })
        .collect()
}

fn rewrite_inline(items: &mut Vec<Inline>, resolver: &mut impl Resolver, usage: Use) {
    *items = std::mem::take(items)
        .into_iter()
        .flat_map(|item| match item {
            Inline::Link { href, content } => html::anchor(
                content
                    .into_iter()
                    .map(|run| Inline::Text {
                        text: run.text,
                        style: run.style,
                    })
                    .collect(),
                resolver.resolve(&href, usage),
                usage,
            ),
            Inline::Image(mut image) => {
                image.url = match resolver.resolve(&image.url, Use::Image) {
                    Address::File { id, .. } => body::file_url(&id),
                    Address::External(address) => address,
                    _ => return vec![body::text(image.alt)],
                };
                image.href = image.href.as_deref().and_then(|href| {
                    match resolver.resolve(href, Use::Link) {
                        Address::Page { id, .. } => Some(body::page_url(&id, None)),
                        Address::File { id, .. } => Some(body::file_url(&id)),
                        Address::External(address) => Some(address),
                        _ => None,
                    }
                });
                vec![Inline::Image(image)]
            }
            other => vec![other],
        })
        .collect();
}
