use std::collections::{BTreeMap, BTreeSet};

use scraper::Html;

use crate::{
    EntryKind, ImportError, MAX_IMPORT_PAGES, MAX_NOTE_BYTES, SourceEntry, SourcePath, SourceTree,
    build::relative_path, html,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Format {
    Html,
    Markdown,
    Csv,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Kind {
    Text,
    Title,
    Status,
    Select,
    MultiSelect,
    Date,
    Checkbox,
    Number,
    Relation,
    Created,
    Updated,
    Files,
    Converted,
    Computed,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Field {
    pub name: String,
    pub kind: Option<Kind>,
    pub text: String,
    pub choices: Vec<Choice>,
    pub links: Vec<(String, String)>,
}

#[derive(Clone, Debug)]
pub(super) struct Choice {
    pub title: String,
    pub color: Option<String>,
    pub group: Option<String>,
}

pub(super) struct View {
    pub name: String,
    pub board: bool,
    pub group: Option<String>,
}

pub(super) struct Node {
    pub path: SourcePath,
    pub source_id: Option<String>,
    pub title: String,
    pub format: Format,
    pub database: bool,
    pub parent: Option<String>,
    pub key: SourcePath,
    pub fields: Vec<Field>,
    pub views: Vec<View>,
    pub preferred_order: Vec<String>,
    pub problem: Option<(crate::NoticeCode, Option<String>)>,
}

pub(super) struct Export {
    pub nodes: BTreeMap<String, Node>,
    pub children: BTreeMap<Option<String>, Vec<String>>,
    paths: BTreeMap<SourcePath, String>,
    titles: BTreeMap<String, Option<String>>,
    ranks: BTreeMap<String, BTreeMap<String, usize>>,
}

pub(super) fn title_id(stem: &str) -> Option<(&str, &str)> {
    let stem = stem.strip_suffix("_all").unwrap_or(stem);
    let (title, id) = stem.rsplit_once(' ')?;
    (id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some((title, id))
}

fn address_id(address: &str) -> Option<String> {
    let link = address.split(['#', '?']).next()?;
    let decoded = nodex_markdown::links::decode_component(link)?;
    let last = decoded.trim_end_matches('/').rsplit(['/', '\\']).next()?;
    let stem = last.rsplit_once('.').map_or(last, |(stem, _)| stem);
    if let Some((_, id)) = title_id(last).or_else(|| title_id(stem)) {
        return Some(id.to_ascii_lowercase());
    }
    // CSV relations may use Notion URLs with bare UUIDs or Title-UUID slugs.
    let tail = stem.get(stem.len().saturating_sub(32)..)?;
    if tail.len() == 32 && tail.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Some(tail.to_ascii_lowercase());
    }
    let uuid = stem.get(stem.len().checked_sub(36)?..)?;
    let mut parts = uuid.split('-');
    let mut id = String::with_capacity(32);
    for length in [8, 4, 4, 4, 12] {
        let part = parts.next()?;
        if part.len() != length || !part.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        id.push_str(part);
    }
    Some(id.to_ascii_lowercase())
}

#[derive(Default)]
struct Alternatives<'a> {
    html: Option<&'a SourceEntry>,
    md: Option<&'a SourceEntry>,
    csv: Option<&'a SourceEntry>,
}

impl Export {
    pub fn load(source: &dyn SourceTree) -> Result<Self, ImportError> {
        let mut files: BTreeMap<String, Alternatives<'_>> = BTreeMap::new();
        let mut paths = BTreeMap::new();
        for entry in source
            .entries()
            .iter()
            .filter(|entry| entry.kind == EntryKind::File)
        {
            let Some((_, id)) = title_id(entry.path.stem()) else {
                continue;
            };
            let id = id.to_ascii_lowercase();
            let variants = files.entry(id.clone()).or_default();
            let slot = match entry.path.extension().as_deref() {
                Some("html" | "htm") => &mut variants.html,
                Some("md" | "markdown") => &mut variants.md,
                Some("csv") if variants.csv.is_none() || entry.path.stem().ends_with("_all") => {
                    &mut variants.csv
                }
                Some("csv") => {
                    paths.insert(entry.path.clone(), id);
                    continue;
                }
                _ => continue,
            };
            paths.insert(entry.path.clone(), id);
            if slot.is_none() || entry.path.stem().ends_with("_all") {
                *slot = Some(entry);
            }
        }
        let mut nodes = BTreeMap::new();
        let mut csvs = Vec::new();
        for (id, files) in files {
            let (entry, format) = if let Some(html) = files.html {
                (html, Format::Html)
            } else if let Some(csv) = files.csv {
                (csv, Format::Csv)
            } else if let Some(md) = files.md {
                (md, Format::Markdown)
            } else {
                continue;
            };
            if nodes.len() >= MAX_IMPORT_PAGES {
                return Err(ImportError::too_large(
                    "The export contains too many Notion pages",
                ));
            }
            let path = entry.path.clone();
            let (title, _) = title_id(path.stem()).unwrap_or((path.stem(), ""));
            let parent = path
                .parent()
                .and_then(|folder| folder.segments().rev_notion_parent(&id));
            let key = path
                .parent()
                .and_then(|folder| {
                    folder.join(path.stem().strip_suffix("_all").unwrap_or(path.stem()))
                })
                .unwrap_or_else(|| path.clone());
            let mut node = Node {
                path: path.clone(),
                source_id: Some(id.clone()),
                title: title.to_owned(),
                format,
                database: files.csv.is_some(),
                parent,
                key,
                fields: Vec::new(),
                views: Vec::new(),
                preferred_order: Vec::new(),
                problem: None,
            };
            if format != Format::Csv {
                match read_note(source, entry) {
                    Ok(text) if format == Format::Html => describe_html(&mut node, &text),
                    Ok(text) => {
                        let (fields, markdown) = front(&text);
                        node.fields = fields;
                        let lower =
                            nodex_markdown::read(markdown, nodex_markdown::ReadOptions::DOCUMENT);
                        if let Ok(blocks) = lower {
                            node.preferred_order = crate::notion::markdown::addresses(&blocks)
                                .into_iter()
                                .filter_map(|link| address_id(&link))
                                .collect();
                        }
                    }
                    Err(problem) => node.problem = Some(problem),
                }
            }
            if let Some(csv) = files.csv {
                csvs.push((id.clone(), csv));
            }
            nodes.insert(id, node);
        }
        let known: BTreeSet<_> = nodes.keys().cloned().collect();
        for node in nodes.values_mut() {
            if node.parent.as_ref().is_some_and(|id| !known.contains(id)) {
                node.parent = None;
            }
        }
        let mut export = Self {
            nodes,
            children: BTreeMap::new(),
            paths,
            titles: BTreeMap::new(),
            ranks: BTreeMap::new(),
        };
        export.index_children();
        for (id, csv) in csvs {
            export.merge_csv(source, &id, csv)?;
        }
        export.index_children();
        export.ranks = export
            .nodes
            .iter()
            .map(|(id, node)| {
                let order = node
                    .preferred_order
                    .iter()
                    .enumerate()
                    .rev()
                    .map(|(rank, id)| (id.clone(), rank))
                    .collect();
                (id.clone(), order)
            })
            .collect();
        if let Some(index) = SourcePath::new("index.html").and_then(|path| source.entry(&path))
            && let Ok(text) = read_note(source, index)
        {
            let document = Html::parse_document(&text);
            let order = html::select(document.root_element(), "a[href]")
                .into_iter()
                .filter_map(|element| element.attr("href").and_then(address_id))
                .enumerate()
                .map(|(rank, id)| (id, rank))
                .collect();
            export.ranks.insert(String::new(), order);
        }
        for (parent, children) in &mut export.children {
            let order = export.ranks.get(parent.as_deref().unwrap_or_default());
            children.sort_by_cached_key(|id| {
                (
                    order
                        .and_then(|order| order.get(id))
                        .copied()
                        .unwrap_or(usize::MAX),
                    natural_key(&export.nodes[id].title),
                    id.clone(),
                )
            });
        }
        for (id, node) in &export.nodes {
            export
                .titles
                .entry(node.title.to_lowercase())
                .and_modify(|id| *id = None)
                .or_insert_with(|| Some(id.clone()));
        }
        Ok(export)
    }

    fn index_children(&mut self) {
        self.children.clear();
        for (id, node) in &self.nodes {
            self.children
                .entry(node.parent.clone())
                .or_default()
                .push(id.clone());
        }
    }

    fn merge_csv(
        &mut self,
        source: &dyn SourceTree,
        id: &str,
        entry: &SourceEntry,
    ) -> Result<(), ImportError> {
        let text = match read_note(source, entry) {
            Ok(text) => text,
            Err(problem) => {
                self.nodes
                    .get_mut(id)
                    .map(|node| node.problem.get_or_insert(problem));
                return Ok(());
            }
        };
        let mut reader = csv::ReaderBuilder::new()
            .flexible(true)
            .from_reader(text.as_bytes());
        let headers = match reader.headers() {
            Ok(headers) => headers.clone(),
            Err(error) => {
                self.bad_csv(id, error);
                return Ok(());
            }
        };
        let mut titles = BTreeMap::<String, Vec<String>>::new();
        for row in self.child_ids(Some(id)).iter().rev() {
            titles
                .entry(self.nodes[row].title.to_lowercase())
                .or_default()
                .push(row.clone());
        }
        let mut seen = BTreeSet::new();
        for (index, record) in reader.records().enumerate() {
            let row = match record {
                Ok(row) => row,
                Err(error) => {
                    self.bad_csv(id, error);
                    continue;
                }
            };
            if row.len() != headers.len()
                && let Some(database) = self.nodes.get_mut(id)
            {
                database.problem = Some((
                    crate::NoticeCode::UnreadableFile,
                    Some("CSV rows do not match the headers".to_owned()),
                ));
            }
            let name = row.get(0).unwrap_or("").trim();
            if name.is_empty() && row.iter().all(|cell| cell.trim().is_empty()) {
                continue;
            }
            let link_id = csv_links(name)
                .into_iter()
                .find_map(|(href, _)| address_id(&href));
            let title = name
                .split_once(" (")
                .filter(|(_, tail)| tail.starts_with("http"))
                .map_or(name, |(title, _)| title);
            let row_id = link_id
                .filter(|candidate| {
                    self.nodes.get(candidate).is_some_and(|node| {
                        node.parent.as_deref() == Some(id) && !seen.contains(candidate)
                    })
                })
                .or_else(|| {
                    titles.get_mut(&title.to_lowercase()).and_then(|rows| {
                        while let Some(row) = rows.pop() {
                            if !seen.contains(&row) {
                                return Some(row);
                            }
                        }
                        None
                    })
                })
                .unwrap_or_else(|| format!("{id}:row-{index}"));
            if self.nodes.len() >= MAX_IMPORT_PAGES && !self.nodes.contains_key(&row_id) {
                return Err(ImportError::too_large(
                    "The export contains too many Notion rows",
                ));
            }
            let row_node = self.nodes.entry(row_id.clone()).or_insert_with(|| Node {
                path: entry.path.clone(),
                key: entry.path.clone(),
                source_id: None,
                title: if title.is_empty() {
                    "Untitled".into()
                } else {
                    title.to_owned()
                },
                format: Format::Csv,
                database: false,
                parent: Some(id.to_owned()),
                fields: Vec::new(),
                views: Vec::new(),
                preferred_order: Vec::new(),
                problem: None,
            });
            seen.insert(row_id.clone());
            for (col, header) in headers.iter().enumerate().skip(1) {
                let name = header.trim();
                if name.is_empty() {
                    continue;
                }
                let text = row.get(col).unwrap_or("").trim();
                if let Some(existing) = row_node.fields.iter_mut().find(|field| field.name == name)
                {
                    if existing.text.is_empty() {
                        existing.text = text.to_owned();
                        existing.links = csv_links(text);
                    }
                    continue;
                }
                row_node.fields.push(Field {
                    name: name.to_owned(),
                    text: text.to_owned(),
                    links: csv_links(text),
                    ..Field::default()
                });
            }
            if let Some(db) = self.nodes.get_mut(id) {
                db.preferred_order.push(row_id);
            }
        }
        Ok(())
    }

    fn bad_csv(&mut self, id: &str, error: csv::Error) {
        if let Some(node) = self.nodes.get_mut(id) {
            node.problem = Some((crate::NoticeCode::UnreadableFile, Some(error.to_string())));
        }
    }

    pub fn child_ids(&self, parent: Option<&str>) -> &[String] {
        self.children
            .get(&parent.map(str::to_owned))
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    pub fn target(&self, from: &SourcePath, href: &str) -> Option<&str> {
        if let Some(path) = relative_path(from, href)
            && let Some(id) = self.paths.get(&path)
        {
            return Some(id);
        }
        let external = html::external(href).is_some();
        if external && !notion_url(href) {
            return None;
        }
        let id = address_id(href)?;
        self.nodes.get_key_value(&id).map(|(key, _)| key.as_str())
    }

    pub fn target_by_title(&self, title: &str) -> Option<&str> {
        self.titles
            .get(&title.to_lowercase())
            .and_then(Option::as_deref)
    }
}

trait ParentId<'a>: Iterator<Item = &'a str> + Sized {
    fn rev_notion_parent(self, own: &str) -> Option<String> {
        self.filter_map(|segment| title_id(segment).map(|(_, id)| id.to_ascii_lowercase()))
            .filter(|parent| parent != own)
            .last()
    }
}
impl<'a, T: Iterator<Item = &'a str>> ParentId<'a> for T {}

type NaturalPart = (bool, usize, String);

pub(super) fn natural_key(title: &str) -> Vec<NaturalPart> {
    let title = title.to_lowercase();
    title
        .chunk_by_char()
        .map(|part| {
            if part.starts_with(|ch: char| ch.is_ascii_digit()) {
                let digits = part.trim_start_matches('0');
                (false, digits.len(), digits.to_owned())
            } else {
                (true, 0, part.to_owned())
            }
        })
        .collect()
}

trait Chunks {
    fn chunk_by_char(&self) -> impl Iterator<Item = &str>;
}
impl Chunks for str {
    fn chunk_by_char(&self) -> impl Iterator<Item = &str> {
        let mut rest = self;
        std::iter::from_fn(move || {
            let numeric = rest.chars().next()?.is_ascii_digit();
            let end = rest
                .char_indices()
                .find(|(_, ch)| ch.is_ascii_digit() != numeric)
                .map_or(rest.len(), |(index, _)| index);
            let (part, next) = rest.split_at(end);
            rest = next;
            Some(part)
        })
    }
}

fn notion_url(url: &str) -> bool {
    let host = url
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or_default()
        .split('/')
        .next()
        .unwrap_or("");
    matches!(
        host,
        "www.notion.so" | "notion.so" | "www.notion.site" | "notion.site"
    ) || host.ends_with(".notion.site")
}

pub(super) fn read_note(
    source: &dyn SourceTree,
    entry: &SourceEntry,
) -> Result<String, (crate::NoticeCode, Option<String>)> {
    use crate::NoticeCode;
    if entry.size > MAX_NOTE_BYTES {
        return Err((NoticeCode::NoteTooLarge, None));
    }
    source
        .read_text(&entry.path)
        .map_err(|error| (NoticeCode::UnreadableFile, Some(error.message)))
}

fn describe_html(node: &mut Node, text: &str) {
    let document = Html::parse_document(text);
    let root = document.root_element();
    for link in html::select(root, "a[href]") {
        if let Some(id) = link.attr("href").and_then(address_id) {
            node.preferred_order.push(id);
        }
    }
    node.database |= !html::select(
        root,
        "table.collection-content, article.collection, .collection-view, [data-database-view]",
    )
    .is_empty();
    for tr in html::select(
        root,
        "table.properties tr, tr.property-row, tr[data-property-type]",
    ) {
        let cells: Vec<_> = tr
            .child_elements()
            .filter(|cell| matches!(cell.value().name(), "td" | "th"))
            .collect();
        let [name, value, ..] = cells.as_slice() else {
            continue;
        };
        let name = html::label(*name);
        if name.is_empty() {
            continue;
        }
        let ty = tr
            .attr("data-property-type")
            .or_else(|| {
                tr.value()
                    .classes()
                    .find_map(|class| class.strip_prefix("property-row-"))
            })
            .or_else(|| {
                value
                    .value()
                    .classes()
                    .find_map(|class| class.strip_prefix("property-value-"))
            });
        let kind = ty.and_then(field_kind);
        let choices = html::select(*value, ".selected-value, .status-value, [data-option-name]")
            .into_iter()
            .filter_map(|item| {
                let title = item
                    .attr("data-option-name")
                    .map(str::to_owned)
                    .unwrap_or_else(|| html::label(item));
                if title.is_empty() {
                    return None;
                }
                let color = html::colors(item);
                let group = item
                    .attr("data-status-group")
                    .or_else(|| item.attr("data-group"))
                    .or_else(|| value.attr("data-status-group"))
                    .map(str::to_owned);
                Some(Choice {
                    title,
                    color: color
                        .background
                        .or(color.text)
                        .map(|color| color.name().to_owned()),
                    group,
                })
            })
            .collect();
        let mut links: Vec<_> = html::select(*value, "a[href]")
            .into_iter()
            .filter_map(|a| Some((a.attr("href")?.to_owned(), html::label(a))))
            .collect();
        if kind == Some(Kind::Files) {
            links.extend(
                html::select(*value, "img[src]")
                    .into_iter()
                    .filter_map(|image| {
                        Some((
                            image.attr("src")?.to_owned(),
                            image.attr("alt").unwrap_or_default().to_owned(),
                        ))
                    }),
            );
        }
        let text = value
            .attr("data-value")
            .map(str::to_owned)
            .or_else(|| {
                html::select(*value, "time[datetime]")
                    .first()
                    .and_then(|time| time.attr("datetime"))
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| html::label(*value));
        let text = if kind == Some(Kind::Checkbox) && text.is_empty() {
            let checked = html::has_class(*value, "checkbox-on")
                || !html::select(*value, ".checkbox-on, input[checked]").is_empty();
            checked.to_string()
        } else {
            text
        };
        node.fields.push(Field {
            name,
            kind,
            text,
            choices,
            links,
        });
    }
    for element in html::select(
        root,
        "table.collection-content, .collection-view, .board-view, .gallery-view, .list-view, [data-database-view], [data-view-type]",
    ) {
        let ty = element
            .attr("data-view-type")
            .or_else(|| element.attr("data-database-view"))
            .unwrap_or("");
        let board = ty.eq_ignore_ascii_case("board") || html::has_class(element, "board-view");
        let name = element
            .attr("data-view-name")
            .or_else(|| element.attr("aria-label"))
            .unwrap_or(if board { "Board" } else { "List" });
        let group = element
            .attr("data-group-by")
            .or_else(|| element.attr("data-group-property"))
            .map(str::to_owned);
        if !node
            .views
            .iter()
            .any(|view| view.name == name && view.board == board && view.group == group)
        {
            node.views.push(View {
                name: name.to_owned(),
                board,
                group,
            });
        }
    }
}

fn field_kind(kind: &str) -> Option<Kind> {
    Some(match kind.to_ascii_lowercase().replace('_', "-").as_str() {
        "title" | "name" => Kind::Title,
        "text" | "rich-text" => Kind::Text,
        "status" => Kind::Status,
        "select" => Kind::Select,
        "multi-select" | "multiselect" => Kind::MultiSelect,
        "date" => Kind::Date,
        "checkbox" => Kind::Checkbox,
        "number" => Kind::Number,
        "relation" => Kind::Relation,
        "created-time" => Kind::Created,
        "last-edited-time" | "updated-time" => Kind::Updated,
        "file" | "files" | "media" => Kind::Files,
        "url" | "email" | "phone" | "phone-number" | "people" | "person" | "created-by"
        | "last-edited-by" => Kind::Converted,
        "formula" | "rollup" => Kind::Computed,
        _ => return None,
    })
}

pub(super) fn front(text: &str) -> (Vec<Field>, &str) {
    let mut rest = text.trim_start_matches('\n');
    let mut fields = Vec::new();
    let Some(first) = rest.lines().next().filter(|line| line.starts_with("# ")) else {
        return (fields, text);
    };
    rest = rest[first.len()..].trim_start_matches('\n');
    while let Some(line) = rest.lines().next() {
        let Some((name, value)) = line.split_once(": ") else {
            break;
        };
        let name = name.trim();
        if name.is_empty()
            || name.starts_with(['[', '#', '-', '>', '*', '!', '`'])
            || name.contains(':')
            || name.len() > 128
        {
            break;
        }
        let text = value.trim();
        fields.push(Field {
            name: name.to_owned(),
            text: text.to_owned(),
            links: csv_links(text),
            ..Field::default()
        });
        rest = rest[line.len()..].strip_prefix('\n').unwrap_or_default();
    }
    (fields, rest.trim_start_matches('\n'))
}

pub(super) fn csv_links(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Ok(inline) = nodex_markdown::read_inline(text, nodex_markdown::ReadOptions::DOCUMENT) {
        out.extend(inline.into_iter().filter_map(|item| match item {
            nodex_markdown::Inline::Link { href, content } => {
                Some((href, content.into_iter().map(|run| run.text).collect()))
            }
            _ => None,
        }));
    }
    // Relation CSVs use “Row title (https://www.notion.so/...)”.
    for part in text.split(", ") {
        if let Some((name, url)) = part.rsplit_once(" (")
            && let Some(url) = url.strip_suffix(')')
            && notion_url(url)
        {
            out.retain(|(href, _)| href.trim_matches(['(', ')']) != url);
            out.push((url.to_owned(), name.to_owned()));
        }
    }
    out
}
