//! HTML and ENML share the same block lowering. Readers supply the meaning of addresses.

use nodex_markdown::{
    Align, Block, BlockKind, Cell, Color, Colors, Inline, InlineImage, Style, StyledText, Table,
};
use scraper::{ElementRef, Node, Selector};

use crate::{NoticeCode, body};

const MAX_DEPTH: usize = 128;

#[derive(Clone)]
pub(crate) enum Address {
    Page {
        id: String,
        title: String,
    },
    File {
        id: String,
        name: String,
        mime: Option<String>,
        bytes: u64,
    },
    External(String),
    Missing,
    Omit,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Use {
    Link,
    PageBlock,
    Image,
    Media,
}

pub(crate) trait Resolver {
    fn resolve(&mut self, address: &str, usage: Use) -> Address;
    fn notice(&mut self, code: NoticeCode, detail: Option<&str>);
}

pub(crate) fn blocks(element: ElementRef<'_>, resolver: &mut impl Resolver) -> Vec<Block> {
    flow(element, resolver, 0, |_| true)
}

pub(crate) fn fragment(markup: &str, resolver: &mut impl Resolver) -> Vec<Block> {
    let document = scraper::Html::parse_fragment(markup);
    report_repairs(&document, resolver);
    blocks(document.root_element(), resolver)
}

pub(crate) fn report_repairs(document: &scraper::Html, resolver: &mut impl Resolver) {
    if let Some(error) = document.errors.iter().find(|error| {
        // Exported fragments omit a document type. This insertion-mode error also
        // covers markup the recovering parser can interpret without changing Blocks.
        !matches!(error.as_ref(), "Unexpected token" | "Bad DOCTYPE")
    }) {
        resolver.notice(NoticeCode::UnreadableFile, Some(error));
    }
}

pub(crate) fn select<'a>(element: ElementRef<'a>, query: &str) -> Vec<ElementRef<'a>> {
    Selector::parse(query)
        .ok()
        .into_iter()
        .flat_map(|selector| element.select(&selector).collect::<Vec<_>>())
        .collect()
}

pub(crate) fn label(element: ElementRef<'_>) -> String {
    element.text().collect::<String>().trim().to_owned()
}

pub(crate) fn has_class(element: ElementRef<'_>, class: &str) -> bool {
    element.value().classes().any(|name| name == class)
}

fn class_matches(element: ElementRef<'_>, prefix: &str) -> bool {
    element
        .value()
        .classes()
        .any(|name| name.starts_with(prefix))
}

pub(crate) fn named_color(name: &str) -> Option<Color> {
    Color::from_name(match name {
        "teal" | "cyan" | "aqua" | "olive" | "lime" => "green",
        "grey" | "silver" => "gray",
        "fuchsia" | "magenta" => "pink",
        "maroon" => "red",
        "navy" => "blue",
        name => name,
    })
}

fn css_color(value: &str) -> Option<Color> {
    let value = value.trim().to_ascii_lowercase();
    named_color(&value).or(match value.as_str() {
        "#ff0000" | "#f00" | "rgb(255, 0, 0)" => Some(Color::Red),
        "#008000" | "#00ff00" | "#0f0" | "rgb(0, 128, 0)" => Some(Color::Green),
        "#0000ff" | "#00f" | "rgb(0, 0, 255)" => Some(Color::Blue),
        "#ffff00" | "#ff0" | "rgb(255, 255, 0)" => Some(Color::Yellow),
        _ => None,
    })
}

pub(crate) fn colors(element: ElementRef<'_>) -> Colors {
    let mut colors = Colors::default();
    for class in element.value().classes() {
        let Some(name) = class
            .strip_prefix("block-color-")
            .or_else(|| class.strip_prefix("highlight-"))
            .or_else(|| class.strip_prefix("select-value-color-"))
        else {
            continue;
        };
        let name = name.strip_suffix("-co").unwrap_or(name);
        if let Some(background) = name
            .strip_suffix("_background")
            .or_else(|| name.strip_suffix("-background"))
        {
            colors.background = named_color(background).or(colors.background);
        } else {
            colors.text = named_color(name).or(colors.text);
        }
    }
    for (key, value) in element
        .attr("style")
        .unwrap_or("")
        .split(';')
        .filter_map(|pair| pair.split_once(':'))
    {
        match key.trim() {
            "color" => colors.text = css_color(value).or(colors.text),
            "background" | "background-color" => {
                colors.background = css_color(value).or(colors.background)
            }
            _ => {}
        }
    }
    colors.text = element.attr("color").and_then(css_color).or(colors.text);
    colors.background = element
        .attr("bgcolor")
        .and_then(css_color)
        .or(colors.background);
    colors
}

fn style(element: ElementRef<'_>, mut parent: Style) -> Style {
    match element.value().name() {
        "b" | "strong" => parent.bold = true,
        "em" | "i" => parent.italic = true,
        "u" | "ins" => parent.underline = true,
        "s" | "del" | "strike" => parent.strike = true,
        "code" | "kbd" | "samp" => parent.code = true,
        "mark" if !class_matches(element, "highlight-") => parent.background = Some(Color::Yellow),
        _ => {}
    }
    let colors = colors(element);
    parent.color = colors.text.or(parent.color);
    parent.background = colors.background.or(parent.background);
    for (key, value) in element
        .attr("style")
        .unwrap_or("")
        .split(';')
        .filter_map(|pair| pair.split_once(':'))
    {
        let value = value.trim();
        match key.trim() {
            "font-weight"
                if value == "bold" || value.parse::<u16>().is_ok_and(|weight| weight >= 600) =>
            {
                parent.bold = true
            }
            "font-style" if matches!(value, "italic" | "oblique") => parent.italic = true,
            "text-decoration" | "text-decoration-line" => {
                parent.underline |= value.contains("underline");
                parent.strike |= value.contains("line-through");
            }
            _ => {}
        }
    }
    parent
}

fn collapsed(text: &str) -> String {
    let mut result = String::new();
    let mut space = false;
    for ch in text.chars() {
        if matches!(ch, ' ' | '\t' | '\r' | '\n' | '\x0c') {
            if !space {
                result.push(' ');
            }
            space = true;
        } else {
            result.push(ch);
            space = false;
        }
    }
    result
}

fn trim(inlines: &mut Vec<Inline>) {
    // Markup formatting often adds padding between sibling tags.
    for index in 1..inlines.len() {
        if matches!(&inlines[index - 1], Inline::Text { text, .. } if text.ends_with([' ', '\n']))
            && let Inline::Text { text, .. } = &mut inlines[index]
        {
            *text = text.trim_start_matches(' ').to_owned();
        }
    }
    if let Some(Inline::Text { text, .. }) = inlines.first_mut() {
        *text = text.trim_start_matches(' ').to_owned();
    }
    if let Some(Inline::Text { text, .. }) = inlines.last_mut() {
        *text = text.trim_end_matches(' ').to_owned();
    }
    inlines.retain(|inline| !matches!(inline, Inline::Text { text, .. } if text.is_empty()));
}

pub(crate) fn inline(element: ElementRef<'_>, resolver: &mut impl Resolver) -> Vec<Inline> {
    let mut out = children_inline(element, resolver, 0, Style::default());
    trim(&mut out);
    out
}

fn children_inline(
    element: ElementRef<'_>,
    resolver: &mut impl Resolver,
    depth: usize,
    inherited: Style,
) -> Vec<Inline> {
    if depth > MAX_DEPTH {
        resolver.notice(NoticeCode::UnsupportedBlock, Some("HTML nesting limit"));
        return vec![body::text(label(element))];
    }
    let mut out = Vec::new();
    for node in element.children() {
        if let Node::Text(text) = node.value() {
            out.push(Inline::Text {
                text: collapsed(text),
                style: inherited.clone(),
            });
        } else if let Some(child) = ElementRef::wrap(node) {
            out.extend(lower_inline(child, resolver, depth + 1, inherited.clone()));
        }
    }
    out
}

fn lower_inline(
    element: ElementRef<'_>,
    resolver: &mut impl Resolver,
    depth: usize,
    inherited: Style,
) -> Vec<Inline> {
    if suppress(element, resolver) {
        return Vec::new();
    }
    let inherited = style(element, inherited);
    let nested = |resolver: &mut _| children_inline(element, resolver, depth, inherited);
    let usage = if is_page_block(element) {
        Use::PageBlock
    } else {
        Use::Link
    };
    match element.value().name() {
        "br" => vec![body::text("\n")],
        "time" => element
            .attr("datetime")
            .and_then(body::date_mention)
            .map_or_else(|| nested(resolver), |date| vec![date]),
        "a" => {
            let content = nested(resolver);
            match element.attr("href") {
                Some(href) => anchor(content, resolver.resolve(href, usage), usage),
                None => content,
            }
        }
        "img" => media(element, resolver, Use::Image, "src"),
        "en-media" => media(element, resolver, Use::Media, "hash"),
        "en-crypt" => {
            resolver.notice(NoticeCode::EncryptedContent, None);
            vec![body::text("Encrypted content")]
        }
        "en-todo" | "input" | "script" | "style" | "head" | "noscript" => Vec::new(),
        _ if equation(element).is_some() => equation(element)
            .into_iter()
            .map(|source| Inline::Math { source })
            .collect(),
        _ => {
            if !matches!(
                element.value().name(),
                "span"
                    | "strong"
                    | "b"
                    | "em"
                    | "i"
                    | "u"
                    | "ins"
                    | "s"
                    | "del"
                    | "strike"
                    | "code"
                    | "kbd"
                    | "samp"
                    | "mark"
                    | "small"
                    | "big"
                    | "font"
                    | "wbr"
                    | "abbr"
                    | "cite"
                    | "label"
                    | "h1"
                    | "h2"
                    | "h3"
                    | "h4"
                    | "h5"
                    | "h6"
                    | "p"
                    | "div"
                    | "time"
            ) {
                resolver.notice(NoticeCode::UnsupportedBlock, Some(element.value().name()));
            }
            nested(resolver)
        }
    }
}

pub(crate) fn anchor(content: Vec<Inline>, address: Address, usage: Use) -> Vec<Inline> {
    let caption = content
        .iter()
        .filter_map(|item| match item {
            Inline::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect::<String>();
    let href = match address {
        Address::Page { id, title }
            if usage == Use::PageBlock || caption.trim() == title || caption.trim().is_empty() =>
        {
            return vec![body::page_mention(&id)];
        }
        Address::Page { id, .. } => body::page_url(&id, None),
        Address::File {
            id,
            name,
            mime,
            bytes,
        } => return vec![body::attachment(&id, &name, mime.as_deref(), Some(bytes))],
        Address::External(href) => href,
        Address::Missing => return content,
        Address::Omit => return Vec::new(),
    };
    let mut runs = Vec::new();
    let mut result = Vec::new();
    for item in content {
        match item {
            Inline::Text { text, style } => runs.push(StyledText { text, style }),
            other => {
                if !runs.is_empty() {
                    result.push(Inline::Link {
                        href: href.clone(),
                        content: std::mem::take(&mut runs),
                    });
                }
                result.push(match other {
                    Inline::Image(mut image) => {
                        image.href = Some(href.clone());
                        Inline::Image(image)
                    }
                    other => other,
                });
            }
        }
    }
    if !runs.is_empty() {
        result.push(Inline::Link {
            href,
            content: runs,
        });
    } else if result.is_empty() {
        result.push(body::link(&href, &href));
    }
    result
}

fn media(
    element: ElementRef<'_>,
    resolver: &mut impl Resolver,
    usage: Use,
    attr: &str,
) -> Vec<Inline> {
    let Some(src) = element.attr(attr) else {
        return Vec::new();
    };
    let alt = element.attr("alt").unwrap_or("");
    let width = element
        .attr("width")
        .and_then(|width| width.parse().ok())
        .filter(|width| *width > 0);
    let image = |url, alt: &str| {
        vec![Inline::Image(InlineImage {
            url,
            alt: alt.into(),
            width,
            href: None,
        })]
    };
    match resolver.resolve(src, usage) {
        Address::File {
            id,
            name,
            mime,
            bytes,
        } => {
            if usage == Use::Image
                || mime
                    .as_deref()
                    .is_some_and(|mime| mime.starts_with("image/"))
            {
                image(body::file_url(&id), alt)
            } else {
                vec![body::attachment(&id, &name, mime.as_deref(), Some(bytes))]
            }
        }
        Address::External(url) if usage == Use::Image => image(url, alt),
        _ if !alt.is_empty() => vec![body::text(alt)],
        _ => Vec::new(),
    }
}

pub(crate) fn is_page_block(element: ElementRef<'_>) -> bool {
    has_class(element, "link-to-page") || has_class(element, "page-link")
}

fn check(element: ElementRef<'_>) -> Option<bool> {
    match element.value().name() {
        "en-todo" => Some(element.attr("checked") == Some("true")),
        "input" if element.attr("type") == Some("checkbox") => {
            Some(element.attr("checked").is_some())
        }
        _ if has_class(element, "checkbox-on") => Some(true),
        _ if has_class(element, "checkbox-off") => Some(false),
        _ => None,
    }
}

fn own_check(element: ElementRef<'_>) -> Option<bool> {
    check(element).or_else(|| {
        element.child_elements().find_map(|child| {
            check(child).or_else(|| {
                (child.value().name() == "p")
                    .then(|| child.child_elements().find_map(check))
                    .flatten()
            })
        })
    })
}

fn heading_level(name: &str) -> Option<u8> {
    match name {
        "h1" => Some(1),
        "h2" => Some(2),
        "h3" => Some(3),
        "h4" | "h5" | "h6" => Some(4),
        _ => None,
    }
}

fn equation(element: ElementRef<'_>) -> Option<String> {
    element
        .attr("data-equation")
        .or_else(|| element.attr("data-latex"))
        .or_else(|| element.attr("data-tex"))
        .map(str::to_owned)
        .or_else(|| {
            (has_class(element, "equation") || has_class(element, "katex")).then(|| {
                select(element, "annotation[encoding='application/x-tex']")
                    .first()
                    .copied()
                    .map(label)
                    .unwrap_or_else(|| label(element))
            })
        })
        .filter(|source| !source.is_empty())
}

fn is_block(element: ElementRef<'_>) -> bool {
    matches!(
        element.value().name(),
        "p" | "div"
            | "section"
            | "article"
            | "aside"
            | "main"
            | "header"
            | "footer"
            | "blockquote"
            | "ul"
            | "ol"
            | "li"
            | "details"
            | "pre"
            | "hr"
            | "table"
            | "figure"
            | "iframe"
            | "object"
            | "video"
            | "audio"
            | "en-crypt"
            | "en-media"
            | "en-note"
    ) || heading_level(element.value().name()).is_some()
        || is_page_block(element)
}

fn flow(
    element: ElementRef<'_>,
    resolver: &mut impl Resolver,
    depth: usize,
    keep: impl Fn(ElementRef<'_>) -> bool,
) -> Vec<Block> {
    if depth > MAX_DEPTH {
        resolver.notice(NoticeCode::UnsupportedBlock, Some("HTML nesting limit"));
        return vec![body::paragraph(vec![body::text(label(element))])];
    }
    let mut out = Vec::new();
    let mut inlines = Vec::new();
    let mut checked = None;
    let colors = colors(element);
    for node in element.children() {
        if let Node::Text(text) = node.value() {
            inlines.push(body::text(collapsed(text)));
        } else if let Some(child) = ElementRef::wrap(node).filter(|item| keep(*item)) {
            let name = child.value().name();
            if name == "en-todo" {
                flush_check(&mut inlines, &mut out, colors, checked.take());
                checked = check(child);
            } else if is_block(child) || (name == "br" && checked.is_some()) {
                flush_check(&mut inlines, &mut out, colors, checked.take());
                if name != "br" {
                    lower_block(child, resolver, depth + 1, &mut out);
                }
            } else {
                inlines.extend(lower_inline(child, resolver, depth + 1, Style::default()));
            }
        }
    }
    flush_check(&mut inlines, &mut out, colors, checked);
    out
}

fn has_en_todo(element: ElementRef<'_>) -> bool {
    element
        .child_elements()
        .any(|child| child.value().name() == "en-todo")
}

fn flush_check(
    inlines: &mut Vec<Inline>,
    out: &mut Vec<Block>,
    colors: Colors,
    checked: Option<bool>,
) {
    if let Some(checked) = checked {
        trim(inlines);
        out.push(Block::new(BlockKind::Check {
            checked,
            text: std::mem::take(inlines),
            colors,
        }));
    } else {
        flush(inlines, out, colors);
    }
}

fn flush(inlines: &mut Vec<Inline>, out: &mut Vec<Block>, colors: Colors) {
    trim(inlines);
    if inlines.is_empty() {
        return;
    }
    if let [Inline::Image(image)] = inlines.as_slice()
        && image.href.is_none()
    {
        out.push(Block::new(BlockKind::Image {
            url: image.url.clone(),
            caption: image.alt.clone(),
            width: image.width,
        }));
        inlines.clear();
        return;
    }
    out.push(Block::new(BlockKind::Paragraph {
        text: std::mem::take(inlines),
        colors,
    }));
}

fn suppress(element: ElementRef<'_>, resolver: &mut impl Resolver) -> bool {
    if [
        "page-cover-image",
        "page-icon",
        "page-icon-icon",
        "page-header-icon",
        "page-header-icon-with-cover",
    ]
    .into_iter()
    .any(|class| has_class(element, class))
    {
        resolver.notice(NoticeCode::PageDecorationDropped, None);
        return true;
    }
    if has_class(element, "table_of_contents") || has_class(element, "table-of-contents") {
        resolver.notice(NoticeCode::UnsupportedBlock, Some("Table of contents"));
        return true;
    }
    has_class(element, "page-title")
        || has_class(element, "properties")
        || has_class(element, "collection-content")
        || has_class(element, "collection-title")
}

fn lower_block(
    element: ElementRef<'_>,
    resolver: &mut impl Resolver,
    depth: usize,
    out: &mut Vec<Block>,
) {
    if suppress(element, resolver) {
        return;
    }
    if has_class(element, "column-list") || has_class(element, "column_list") {
        resolver.notice(NoticeCode::ColumnsFlattened, None);
    }
    if is_page_block(element) {
        let link = if element.value().name() == "a" {
            Some(element)
        } else {
            select(element, "a[href]").first().copied()
        };
        if let Some(link) = link
            && let Some(href) = link.attr("href")
        {
            match resolver.resolve(href, Use::PageBlock) {
                Address::Page { id, .. } => out.push(Block::new(BlockKind::PageRef { page: id })),
                Address::Omit => {}
                address => out.push(body::paragraph(anchor(
                    inline(link, resolver),
                    address,
                    Use::PageBlock,
                ))),
            }
            return;
        }
    }
    let name = element.value().name();
    let colors = colors(element);
    if let Some(level) = heading_level(name) {
        out.push(Block::new(BlockKind::Heading {
            level,
            toggleable: false,
            text: inline(element, resolver),
            colors,
        }));
        return;
    }
    if has_class(element, "callout") || name == "aside" {
        out.push(callout(element, resolver, depth));
        return;
    }
    if let Some(source) = equation(element).filter(|_| name != "p") {
        out.push(Block::new(BlockKind::Math { source }));
        return;
    }
    let block = match name {
        "hr" => Block::new(BlockKind::Divider),
        "pre" => code(element),
        "table" => {
            if let Some(table) = table(element, resolver) {
                out.push(Block::new(BlockKind::Table(table)));
            }
            return;
        }
        "ul" if has_class(element, "toggle") => {
            for item in element.child_elements() {
                out.extend(flow(item, resolver, depth, |_| true));
            }
            return;
        }
        "ul" | "ol" => {
            out.extend(list(element, resolver, depth));
            return;
        }
        "details" => toggle(element, resolver, depth),
        "blockquote" => with_children(flow(element, resolver, depth, |_| true), |text| {
            BlockKind::Quote { text, colors }
        }),
        "en-media" => {
            let mut inline = media(element, resolver, Use::Media, "hash");
            flush(&mut inline, out, Colors::default());
            return;
        }
        "en-crypt" => {
            resolver.notice(NoticeCode::EncryptedContent, None);
            body::paragraph(vec![body::text("Encrypted content")])
        }
        "figure"
            if ["bookmark", "external-embed", "file", "link"]
                .iter()
                .any(|class| has_class(element, class)) =>
        {
            let embedded = has_class(element, "external-embed");
            if embedded {
                resolver.notice(NoticeCode::UnsupportedEmbed, None);
            }
            let Some(link) = select(element, "a[href]").first().copied() else {
                return out.extend(flow(element, resolver, depth, |_| true));
            };
            let href = link.attr("href").unwrap_or_default();
            body::paragraph(anchor(
                vec![body::text(label(link))],
                resolver.resolve(href, Use::Link),
                Use::Link,
            ))
        }
        "iframe" | "object" | "video" | "audio" => {
            resolver.notice(NoticeCode::UnsupportedEmbed, None);
            let Some(src) = element
                .attr("src")
                .or_else(|| element.attr("data"))
                .or_else(|| element.child_elements().find_map(|child| child.attr("src")))
            else {
                return;
            };
            body::paragraph(anchor(
                vec![body::text(src)],
                resolver.resolve(src, Use::Link),
                Use::Link,
            ))
        }
        "figure" if has_class(element, "image") => {
            let Some(image) = select(element, "img[src]").first().copied() else {
                return;
            };
            let mut inlines = media(image, resolver, Use::Image, "src");
            if let [Inline::Image(image)] = inlines.as_mut_slice()
                && let Some(caption) = select(element, "figcaption").first().copied()
            {
                image.alt = label(caption).replace(['\r', '\n'], " ");
            }
            flush(&mut inlines, out, Colors::default());
            return;
        }
        "figure" => {
            let mut body = flow(element, resolver, depth, |child| {
                child.value().name() != "figcaption"
            });
            if let Some(caption) = element
                .child_elements()
                .find(|child| child.value().name() == "figcaption")
            {
                let caption_text = label(caption);
                if let [
                    Block {
                        kind: BlockKind::Image { caption, .. },
                        ..
                    },
                ] = body.as_mut_slice()
                {
                    *caption = caption_text.replace(['\r', '\n'], " ");
                } else {
                    body.extend(flow(caption, resolver, depth, |_| true));
                }
            }
            out.extend(body);
            return;
        }
        "p" | "div" | "li" if own_check(element).is_some() && !has_en_todo(element) => {
            let checked = own_check(element).unwrap_or_default();
            with_children(
                flow(element, resolver, depth, |child| check(child).is_none()),
                |text| BlockKind::Check {
                    checked,
                    text,
                    colors,
                },
            )
        }
        _ => {
            out.extend(flow(element, resolver, depth, |_| true));
            return;
        }
    };
    out.push(block);
}

fn with_children(mut blocks: Vec<Block>, kind: impl FnOnce(Vec<Inline>) -> BlockKind) -> Block {
    let first = match blocks.first() {
        Some(Block {
            kind: BlockKind::Paragraph { .. },
            ..
        }) => match blocks.remove(0).kind {
            BlockKind::Paragraph { text, .. } => text,
            _ => Vec::new(),
        },
        _ => Vec::new(),
    };
    Block {
        id: None,
        kind: kind(first),
        children: blocks,
    }
}

fn list(element: ElementRef<'_>, resolver: &mut impl Resolver, depth: usize) -> Vec<Block> {
    let numbered = element.value().name() == "ol";
    let start = element.attr("start").and_then(|number| number.parse().ok());
    element
        .child_elements()
        .filter(|child| child.value().name() == "li")
        .enumerate()
        .map(|(index, item)| {
            let mut colors = colors(item);
            if colors.is_empty() {
                colors = self::colors(element);
            }
            let checked =
                own_check(item).or_else(|| has_class(element, "to-do-list").then_some(false));
            with_children(
                flow(item, resolver, depth + 1, |child| check(child).is_none()),
                |text| match checked {
                    Some(checked) => BlockKind::Check {
                        checked,
                        text,
                        colors,
                    },
                    None if numbered => BlockKind::Numbered {
                        start: if index == 0 { start } else { None },
                        text,
                        colors,
                    },
                    None => BlockKind::Bullet { text, colors },
                },
            )
        })
        .collect()
}

fn toggle(element: ElementRef<'_>, resolver: &mut impl Resolver, depth: usize) -> Block {
    let summary = element
        .child_elements()
        .find(|child| child.value().name() == "summary");
    let title = summary
        .map(|summary| inline(summary, resolver))
        .unwrap_or_default();
    let level = summary.and_then(|summary| {
        summary
            .child_elements()
            .find_map(|child| heading_level(child.value().name()))
    });
    let colors = colors(element);
    let kind = if let Some(level) = level {
        BlockKind::Heading {
            level,
            toggleable: true,
            text: title,
            colors,
        }
    } else {
        BlockKind::Toggle {
            text: title,
            colors,
        }
    };
    Block {
        id: None,
        kind,
        children: flow(element, resolver, depth, |child| Some(child) != summary),
    }
}

fn callout(element: ElementRef<'_>, resolver: &mut impl Resolver, depth: usize) -> Block {
    let icon = select(element, ".icon, .callout-icon").first().copied();
    let marker = icon
        .map(label)
        .filter(|icon| !icon.is_empty())
        .unwrap_or_else(|| "💬".to_owned());
    // A callout keeps its icon. Its source color is left out: a Nodex callout has its own
    // surface, and a background on it would paint only its first line.
    // Notion wraps the icon and content together in a single container.
    let content = icon
        .and_then(|icon| icon.parent().and_then(ElementRef::wrap))
        .unwrap_or(element);
    with_children(
        flow(content, resolver, depth, |child| Some(child) != icon),
        |text| BlockKind::Callout {
            icon: marker,
            text,
            colors: Colors::default(),
        },
    )
}

fn code(element: ElementRef<'_>) -> Block {
    let code = element
        .child_elements()
        .find(|child| child.value().name() == "code")
        .unwrap_or(element);
    let language = code
        .attr("data-language")
        .or_else(|| element.attr("data-language"))
        .or_else(|| {
            code.value()
                .classes()
                .chain(element.value().classes())
                .find_map(|class| {
                    class
                        .strip_prefix("language-")
                        .or_else(|| class.strip_prefix("lang-"))
                })
        })
        .unwrap_or("text");
    Block::new(BlockKind::Code {
        language: nodex_markdown::code_languages::language_id(language).to_owned(),
        code: code.text().collect(),
    })
}

pub(super) fn table(element: ElementRef<'_>, resolver: &mut impl Resolver) -> Option<Table> {
    let mut table = Table {
        color: colors(element).text,
        ..Table::default()
    };
    let mut column_headers = Vec::new();
    for row in element
        .child_elements()
        .flat_map(|node| match node.value().name() {
            "tr" => vec![node],
            "thead" | "tbody" | "tfoot" => node
                .child_elements()
                .filter(|child| child.value().name() == "tr")
                .collect(),
            _ => Vec::new(),
        })
    {
        let mut headers = Vec::new();
        let cells: Vec<_> = row
            .child_elements()
            .filter(|cell| matches!(cell.value().name(), "td" | "th"))
            .map(|cell| {
                headers.push(
                    cell.value().name() == "th"
                        || has_class(cell, "table-header")
                        || has_class(cell, "simple-table-header"),
                );
                if cell.attr("rowspan").is_some_and(|value| value != "1")
                    || cell.attr("colspan").is_some_and(|value| value != "1")
                {
                    resolver.notice(NoticeCode::UnsupportedBlock, Some("Merged table cells"));
                }
                let align = match cell.attr("align").or_else(|| {
                    cell.attr("style").and_then(|style| {
                        style
                            .split(';')
                            .find_map(|item| item.trim().strip_prefix("text-align:").map(str::trim))
                    })
                }) {
                    Some("center") => Align::Center,
                    Some("right") => Align::Right,
                    _ => Align::Left,
                };
                let bg = colors(cell).background.or_else(|| {
                    has_class(cell, "simple-table-header-color").then_some(Color::Gray)
                });
                Cell {
                    text: inline(cell, resolver),
                    background: bg,
                    align,
                }
            })
            .collect();
        if !cells.is_empty() {
            if table.rows.is_empty() {
                table.header_row = headers.iter().all(|header| *header);
            }
            column_headers.push(headers.first().copied().unwrap_or(false));
            table.rows.push(cells);
        }
    }
    let body_headers = &column_headers[usize::from(table.header_row)..];
    table.header_column = !body_headers.is_empty() && body_headers.iter().all(|header| *header);
    (!table.rows.is_empty()).then_some(table)
}

/// Source addresses allowed to remain live after import. Local paths must resolve inside
/// the source tree and are never copied to a live image or link as host filesystem paths.
pub(crate) fn external(value: &str) -> Option<String> {
    let value = value.trim();
    let (scheme, _) = value.split_once(':')?;
    ["http", "https", "mailto", "tel"]
        .iter()
        .any(|allowed| scheme.eq_ignore_ascii_case(allowed))
        .then(|| value.to_owned())
}
