use std::collections::{BTreeMap, BTreeSet};

use nodex_markdown::{Block, BlockKind, Color, Inline, InlineImage, Style, StyledText};
use percent_encoding::percent_decode_str;

use super::{
    database,
    resolve::{self, Kind, Links, Target},
    vault::{Note, Vault},
};
use crate::markdown::{
    dialect::{Parsed, Token, Wiki, heading_slug, marker},
    frontmatter,
};
use crate::{NoticeCode, Notices, Origin, SourcePath, Totals, body};

#[derive(Default)]
pub(super) struct Identities {
    pub pages: BTreeMap<SourcePath, String>,
    pub files: BTreeMap<SourcePath, String>,
    pub drawings: BTreeMap<SourcePath, String>,
    pub anchors: BTreeMap<(SourcePath, String), String>,
}

#[derive(Default)]
pub(super) struct Audit {
    pub notices: Notices,
    pub totals: Totals,
    pub used_files: BTreeSet<SourcePath>,
    pub used_blocks: BTreeSet<String>,
}

/// Keeps every anchor named by a body or Canvas in the target Page's Blocks.
pub(super) fn anchor_target<'a>(
    vault: &'a Vault,
    ids: Option<&'a Identities>,
    path: &SourcePath,
    fragment: &str,
    used: Option<&mut BTreeSet<String>>,
) -> Option<&'a str> {
    let key = if fragment.starts_with('^') {
        fragment.to_owned()
    } else {
        heading_slug(fragment)
    };
    let anchor = vault.notes.get(path)?.body.anchors.get(&key)?;
    let id = ids.and_then(|ids| ids.anchors.get(&(path.clone(), anchor.clone())));
    if let (Some(id), Some(used)) = (id, used) {
        used.insert(id.clone());
    }
    Some(id.map_or(anchor, String::as_str))
}

pub(super) struct Renderer<'a, 'b> {
    pub vault: &'a Vault,
    pub links: &'a Links<'a>,
    /// No allocated identities are needed to resolve targets during review.
    pub ids: Option<&'a Identities>,
    pub audit: &'b mut Audit,
}

impl<'a> Renderer<'a, '_> {
    pub fn note(&mut self, path: &'a SourcePath, row: bool) -> Vec<Block> {
        let note = &self.vault.notes[path];
        let mut body = NoteRenderer {
            notation: &note.body,
            path,
            renderer: self,
            track_placements: !row,
        };
        let properties = body.properties(note, row);
        body.track_placements = true;
        let mut index = 0;
        let mut blocks = body.blocks(&note.body.blocks, &mut index);
        if let Some(properties) = properties {
            if blocks.len() == 1 && blocks[0] == Block::empty_paragraph() {
                blocks.clear();
            }
            blocks.insert(0, properties);
        }
        if blocks.is_empty() {
            blocks.push(Block::empty_paragraph());
        }
        nodex_markdown::normalize_blocks(&mut blocks);
        blocks
    }
}

struct NoteRenderer<'a, 'b, 'c> {
    notation: &'a Parsed,
    path: &'a SourcePath,
    track_placements: bool,
    renderer: &'c mut Renderer<'a, 'b>,
}

impl NoteRenderer<'_, '_, '_> {
    fn properties(&mut self, note: &Note, row: bool) -> Option<Block> {
        let values = note
            .properties
            .iter()
            .filter(|property| !frontmatter::internal(&property.key));
        let mut rows = Vec::new();
        for property in values {
            let inlines = if property.key == "tags" {
                body::join_values(
                    database::tag_names(&property.value)
                        .into_iter()
                        .map(|tag| vec![body::text(format!("#{tag}"))])
                        .collect(),
                )
            } else {
                body::join_values(
                    property
                        .value
                        .items()
                        .iter()
                        .map(|value| {
                            let text = value.display();
                            let inline = if let Some(link) = value.string().and_then(Wiki::parse) {
                                self.wiki(&link, false, &Style::default()).inline
                            } else if frontmatter::is_date(&text) || frontmatter::is_datetime(&text)
                            {
                                body::date_mention(&text).unwrap_or_else(|| body::text(text))
                            } else {
                                if frontmatter::is_local_datetime(&text) {
                                    self.notice(
                                        NoticeCode::PropertyBecameText,
                                        Some(&property.name),
                                    );
                                }
                                body::text(text)
                            };
                            vec![inline]
                        })
                        .collect(),
                )
            };
            if !row {
                rows.push((property.name.clone(), inlines));
            }
        }
        body::properties_table(rows)
    }

    fn blocks(&mut self, blocks: &[Block], index: &mut usize) -> Vec<Block> {
        let mut out = Vec::new();
        for original in blocks {
            let at = *index;
            *index += 1;
            let mut block = Block::new(original.kind.clone());
            block.children = self.blocks(&original.children, index);
            // Callout body lines in the quote's leading paragraph are part of that quote's
            // source slot. Move them into children without walking the source slot twice.
            if let BlockKind::Quote { text, colors } = &mut block.kind
                && let Some(Inline::Text { text: lead, .. }) = text.first_mut()
                && let Some((
                    0,
                    end,
                    Token::Callout {
                        icon,
                        default_title,
                    },
                )) = marker(lead, &self.notation.prefix, &self.notation.tokens)
            {
                *lead = lead[end..].trim_start_matches([' ', '\t']).into();
                let tail = split_first_line(text);
                if text
                    .iter()
                    .all(|inline| matches!(inline, Inline::Text { text, .. } if text.is_empty()))
                {
                    *text = vec![body::text(default_title)];
                }
                if !tail.is_empty() {
                    let tail = self.content(&tail, true);
                    let children = split_paragraph(tail);
                    block.children.splice(0..0, children);
                }
                block.kind = BlockKind::Callout {
                    icon: (*icon).into(),
                    text: std::mem::take(text),
                    colors: *colors,
                };
            }

            let mut converted = match &mut block.kind {
                BlockKind::Paragraph { text, .. } => {
                    let parts = self.content(text, true);
                    if parts.iter().any(|part| part.block.is_some()) {
                        let mut pieces = split_paragraph(parts);
                        if let Some(last) = pieces.last_mut() {
                            if last.accepts_children() {
                                last.children.append(&mut block.children);
                            } else {
                                pieces.append(&mut block.children);
                            }
                        }
                        pieces
                    } else {
                        *text = parts.into_iter().map(|part| part.inline).collect();
                        vec![block]
                    }
                }
                BlockKind::Heading { text, .. }
                | BlockKind::Bullet { text, .. }
                | BlockKind::Numbered { text, .. }
                | BlockKind::Check { text, .. }
                | BlockKind::Toggle { text, .. }
                | BlockKind::Quote { text, .. }
                | BlockKind::Prompt { text, .. }
                | BlockKind::Callout { text, .. } => {
                    *text = self
                        .content(text, false)
                        .into_iter()
                        .map(|part| part.inline)
                        .collect();
                    vec![block]
                }
                BlockKind::Table(table) => {
                    for cell in table.rows.iter_mut().flatten() {
                        cell.text = self
                            .content(&cell.text, false)
                            .into_iter()
                            .map(|part| part.inline)
                            .collect();
                    }
                    vec![block]
                }
                BlockKind::Image {
                    url,
                    caption,
                    width,
                } => {
                    let alt = if caption.is_empty() {
                        Vec::new()
                    } else {
                        vec![StyledText {
                            text: caption.clone(),
                            style: Style::default(),
                        }]
                    };
                    if let Some(part) = self.markdown_link(url, &alt, true, true, *width) {
                        match part.block {
                            Some(kind) => block.kind = kind,
                            None => block.kind = body::paragraph(vec![part.inline]).kind,
                        }
                    }
                    vec![block]
                }
                BlockKind::Page | BlockKind::Database | BlockKind::Canvas => {
                    self.notice(
                        NoticeCode::UnsupportedBlock,
                        Some("Embedded document shell"),
                    );
                    vec![body::paragraph(vec![body::text(match block.kind {
                        BlockKind::Page => "Page",
                        BlockKind::Database => "Database",
                        _ => "Canvas",
                    })])]
                }
                _ => vec![block],
            };
            if let Some(key) = self.notation.anchor_blocks.get(&at)
                && let Some(ids) = self.renderer.ids
                && let Some(block) = converted.last_mut()
            {
                block.id = ids.anchors.get(&(self.path.clone(), key.clone())).cloned();
            }
            out.append(&mut converted);
        }
        out
    }

    fn content(&mut self, inlines: &[Inline], can_embed: bool) -> Vec<Part> {
        let mut out = Vec::new();
        let mut highlighted = false;
        for inline in inlines {
            match inline {
                Inline::Text { text, style } if !style.code => {
                    let mut rest = text.as_str();
                    while let Some((start, end, token)) =
                        marker(rest, &self.notation.prefix, &self.notation.tokens)
                    {
                        let before = if matches!(token, Token::Anchor(_)) {
                            rest[..start].trim_end_matches([' ', '\t'])
                        } else {
                            &rest[..start]
                        };
                        push_text(&mut out, before, with_highlight(style, highlighted));
                        match token {
                            Token::Wiki { link, standalone } => out.push(self.wiki(
                                link,
                                can_embed && *standalone,
                                &with_highlight(style, highlighted),
                            )),
                            Token::Highlight => highlighted = !highlighted,
                            Token::Anchor(_) => {
                                if before.is_empty() {
                                    trim_trailing_space(&mut out);
                                }
                            }
                            Token::Footnote(number) => push_text(
                                &mut out,
                                &format!("[{number}]"),
                                with_highlight(style, highlighted),
                            ),
                            Token::Callout { default_title, .. } => {
                                push_text(&mut out, &format!("[!{default_title}]"), style.clone())
                            }
                        }
                        rest = &rest[end..];
                    }
                    push_text(&mut out, rest, with_highlight(style, highlighted));
                }
                Inline::Link { href, content } => {
                    let mut content = content.clone();
                    for run in &mut content {
                        run.style = with_highlight(&run.style, highlighted && !run.style.code);
                        run.text = self.literal_tokens(&run.text);
                    }
                    let href = self.literal_tokens(href);
                    out.push(
                        self.markdown_link(&href, &content, false, false, None)
                            .unwrap_or_else(|| Part::inline(Inline::Link { href, content })),
                    );
                }
                Inline::Image(image) => {
                    let label = [StyledText {
                        text: self.literal_tokens(&image.alt),
                        style: Style::default(),
                    }];
                    let url = self.literal_tokens(&image.url);
                    let mut part = self
                        .markdown_link(&url, &label, true, false, image.width)
                        .unwrap_or_else(|| Part::inline(Inline::Image(image.clone())));
                    if let Inline::Image(image_out) = &mut part.inline
                        && let Some(href) = &image.href
                    {
                        image_out.href = self
                            .markdown_link(href, &label, false, false, None)
                            .and_then(|p| match p.inline {
                                Inline::Link { href, .. } => Some(href),
                                _ => None,
                            })
                            .or_else(|| Some(href.clone()));
                    }
                    out.push(part);
                }
                _ => out.push(Part::inline(inline.clone())),
            }
        }
        out
    }

    fn literal_tokens(&self, text: &str) -> String {
        let mut value = String::new();
        let mut rest = text;
        while let Some((start, end, token)) =
            marker(rest, &self.notation.prefix, &self.notation.tokens)
        {
            value.push_str(&rest[..start]);
            match token {
                Token::Wiki { link, .. } => value.push_str(&link.literal),
                Token::Anchor(id) => value.push_str(id),
                Token::Highlight => value.push_str("=="),
                Token::Callout { default_title, .. } => {
                    value.push_str(&format!("[!{default_title}]"))
                }
                Token::Footnote(number) => value.push_str(&format!("[{number}]")),
            }
            rest = &rest[end..];
        }
        value.push_str(rest);
        value
    }

    fn wiki(&mut self, link: &Wiki, standalone: bool, style: &Style) -> Part {
        let (name, fragment) = split_fragment(&link.target);
        let target = self.renderer.links.lookup(self.path, name, false);
        let raw_label = link.label.as_deref().filter(|label| !label.is_empty());
        let size = if link.embed
            && target.is_some_and(|target| {
                target.kind == Kind::File && self.renderer.vault.files[target.path].image()
            }) {
            raw_label
                .and_then(|width| width.split('x').next()?.parse::<u32>().ok())
                .filter(|&width| width > 0)
        } else {
            None
        };
        let label = raw_label.filter(|_| size.is_none()).unwrap_or(&link.target);
        let link_label = vec![StyledText {
            text: label.into(),
            style: style.clone(),
        }];
        let mut result = self
            .resolve(Link {
                target,
                fragment,
                original: &link.target,
                label: &link_label,
                mention: raw_label.is_none() && fragment.is_none(),
                embed: link.embed,
                standalone,
                width: size,
            })
            .unwrap_or_else(|| {
                Part::inline(Inline::Text {
                    text: link.literal.clone(),
                    style: style.clone(),
                })
            });
        if size.is_some() {
            if let Inline::Image(image) = &mut result.inline {
                image.alt.clear();
            }
            if let Some(BlockKind::Image { caption, .. }) = &mut result.block {
                caption.clear();
            }
        }
        result
    }

    fn markdown_link(
        &mut self,
        url: &str,
        label: &[StyledText],
        embed: bool,
        standalone: bool,
        width: Option<u32>,
    ) -> Option<Part> {
        if !resolve::local_url(url) {
            return None;
        }
        let (name, fragment) = split_fragment(url);
        let fragment = fragment.map(|value| percent_decode_str(value).decode_utf8_lossy());
        let target = self.renderer.links.lookup(self.path, name, true);
        let fallback = label.is_empty().then(|| {
            vec![StyledText {
                text: url.into(),
                style: Style::default(),
            }]
        });
        // An unresolved Markdown link keeps its original destination.
        self.resolve(Link {
            target,
            fragment: fragment.as_deref(),
            original: url,
            label: fallback.as_deref().unwrap_or(label),
            mention: false,
            embed,
            standalone,
            width,
        })
    }

    fn resolve(&mut self, link: Link<'_>) -> Option<Part> {
        if link.target.is_none_or(|target| target.kind == Kind::Note) {
            self.renderer.audit.totals.links += 1;
        }
        let Some(target) = link.target else {
            self.unresolved(link.original);
            return None;
        };
        match target.kind {
            Kind::Note => {
                let id = self
                    .renderer
                    .ids
                    .and_then(|ids| ids.pages.get(target.path))
                    .map_or(target.path.as_str(), String::as_str);
                let block = if let Some(fragment) = link.fragment {
                    let Some(block) = anchor_target(
                        self.renderer.vault,
                        self.renderer.ids,
                        target.path,
                        fragment,
                        self.track_placements
                            .then_some(&mut self.renderer.audit.used_blocks),
                    ) else {
                        self.unresolved(link.original);
                        return None;
                    };
                    Some(block)
                } else {
                    None
                };
                if link.embed && block.is_some() {
                    self.notice(NoticeCode::UnsupportedEmbed, Some(link.original));
                }
                if link.embed && block.is_none() && link.standalone {
                    return Some(Part {
                        inline: body::page_mention(id),
                        block: Some(BlockKind::PageRef { page: id.into() }),
                    });
                }
                if link.mention || link.embed && block.is_none() {
                    return Some(Part::inline(body::page_mention(id)));
                }
                Some(Part::link(body::page_url(id, block), link.label))
            }
            Kind::Drawing => {
                if link.embed || link.fragment.is_some() {
                    self.notice(NoticeCode::UnsupportedEmbed, Some(link.original));
                }
                let id = self
                    .renderer
                    .ids
                    .and_then(|ids| ids.drawings.get(target.path))
                    .map_or(target.path.as_str(), String::as_str);
                Some(Part::link(body::page_url(id, None), link.label))
            }
            Kind::File => {
                let label = link
                    .label
                    .iter()
                    .map(|run| run.text.as_str())
                    .collect::<String>();
                if self.track_placements {
                    self.renderer.audit.used_files.insert(target.path.clone());
                }
                let id = self
                    .renderer
                    .ids
                    .and_then(|ids| ids.files.get(target.path))
                    .map_or(target.path.as_str(), String::as_str);
                let file = &self.renderer.vault.files[target.path];
                let linked = !link.embed || link.fragment.is_some();
                if link.fragment.is_some() {
                    self.notice(
                        if link.embed {
                            NoticeCode::UnsupportedEmbed
                        } else {
                            NoticeCode::UnsupportedBlock
                        },
                        Some(link.original),
                    );
                }
                if file.image() && !linked {
                    let url = body::file_url(id);
                    let caption = label;
                    let block = link.standalone.then(|| BlockKind::Image {
                        url: url.clone(),
                        caption: caption.clone(),
                        width: link.width,
                    });
                    return Some(Part {
                        inline: Inline::Image(InlineImage {
                            url,
                            alt: caption,
                            width: link.width,
                            href: None,
                        }),
                        block,
                    });
                }
                let name = if linked && !label.is_empty() {
                    &label
                } else {
                    target.path.file_name()
                };
                let mut attachment = body::attachment(id, name, file.mime, Some(file.size));
                if let Inline::Attachment(attachment) = &mut attachment {
                    attachment.link = linked;
                }
                Some(Part::inline(attachment))
            }
        }
    }

    fn unresolved(&mut self, target: &str) {
        self.renderer.audit.totals.unresolved_links += 1;
        self.notice(NoticeCode::UnresolvedLink, Some(target));
    }

    fn notice(&mut self, code: NoticeCode, detail: Option<&str>) {
        let id = self
            .renderer
            .ids
            .and_then(|ids| ids.pages.get(self.path))
            .map(String::as_str);
        self.renderer
            .audit
            .notices
            .note(code, self.path, id, detail);
    }
}

struct Link<'a> {
    target: Option<Target<'a>>,
    fragment: Option<&'a str>,
    original: &'a str,
    label: &'a [StyledText],
    mention: bool,
    embed: bool,
    standalone: bool,
    width: Option<u32>,
}

struct Part {
    inline: Inline,
    block: Option<BlockKind>,
}

impl Part {
    fn inline(inline: Inline) -> Self {
        Self {
            inline,
            block: None,
        }
    }

    fn link(href: String, label: &[StyledText]) -> Self {
        Self::inline(Inline::Link {
            href,
            content: label.to_vec(),
        })
    }
}

fn split_fragment(url: &str) -> (&str, Option<&str>) {
    url.split_once('#').map_or((url, None), |(name, fragment)| {
        (name, (!fragment.is_empty()).then_some(fragment))
    })
}

fn with_highlight(style: &Style, highlight: bool) -> Style {
    let mut style = style.clone();
    if highlight {
        style.background = Some(Color::Yellow);
    }
    style
}

fn push_text(out: &mut Vec<Part>, text: &str, style: Style) {
    if !text.is_empty() {
        out.push(Part::inline(Inline::Text {
            text: text.into(),
            style,
        }));
    }
}

fn trim_trailing_space(parts: &mut Vec<Part>) {
    while let Some(Part {
        inline: Inline::Text { text, .. },
        ..
    }) = parts.last_mut()
    {
        text.truncate(text.trim_end_matches([' ', '\t']).len());
        if !text.is_empty() {
            break;
        }
        parts.pop();
    }
}

fn split_first_line(content: &mut Vec<Inline>) -> Vec<Inline> {
    let Some((at, line)) = content
        .iter()
        .enumerate()
        .find_map(|(at, inline)| match inline {
            Inline::Text { text, style } if !style.code => text.find('\n').map(|line| (at, line)),
            _ => None,
        })
    else {
        return Vec::new();
    };
    let mut tail = content.split_off(at + 1);
    if let Inline::Text { text, style } = &mut content[at] {
        if line + 1 < text.len() {
            tail.insert(
                0,
                Inline::Text {
                    text: text[line + 1..].into(),
                    style: style.clone(),
                },
            );
        }
        text.truncate(line);
    }
    tail
}

fn split_paragraph(parts: Vec<Part>) -> Vec<Block> {
    let mut blocks = Vec::new();
    let mut text = Vec::new();
    let mut after_embed = false;
    for Part { mut inline, block } in parts {
        if let Some(kind) = block {
            if let Some(Inline::Text { text, .. }) = text.last_mut() {
                text.truncate(text.trim_end_matches('\n').len());
            }
            if text
                .iter()
                .any(|inline| !matches!(inline, Inline::Text { text, .. } if text.is_empty()))
            {
                blocks.push(body::paragraph(std::mem::take(&mut text)));
            } else {
                text.clear();
            }
            blocks.push(Block::new(kind));
            after_embed = true;
        } else {
            if after_embed && let Inline::Text { text, .. } = &mut inline {
                *text = text.trim_start_matches('\n').to_owned();
                if text.is_empty() {
                    continue;
                }
            }
            after_embed = false;
            text.push(inline);
        }
    }
    if !text.is_empty() {
        blocks.push(body::paragraph(text));
    }
    blocks
}

pub(super) fn origin(path: &SourcePath, note: Option<&Note>) -> Origin {
    let timestamp = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| note?.field(key)?.string().and_then(frontmatter::timestamp))
    };
    Origin {
        path: path.clone(),
        source_id: None,
        created: timestamp(&["created", "date created"]),
        updated: timestamp(&["updated", "date modified"]),
    }
}

pub(super) fn drop_unused_ids(blocks: &mut [Block], used: &BTreeSet<String>) {
    for block in blocks {
        if block.id.as_ref().is_some_and(|id| !used.contains(id)) {
            block.id = None;
        }
        drop_unused_ids(&mut block.children, used);
    }
}
