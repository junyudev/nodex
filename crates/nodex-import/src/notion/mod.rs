//! Notion HTML and Markdown & CSV exports.

mod export;
mod markdown;
mod properties;

use std::collections::{BTreeMap, BTreeSet};

use nodex_markdown::{Block, Inline};
use scraper::Html;

use crate::{
    ContainerKind, ContainerMode, EntryKind, IdAllocator, IdRole, ImportError, NoticeCode, Origin,
    Outline, OutlineNode, Plan, PlanDatabase, PlanFileEntry, PlanItem, PlanOptions, PlanPage,
    PlanParent, PlanRelations, PlanView, PlanViewLayout, SourceKind, SourcePath, SourceTree, body,
    build::{Build, page_parent, relative_path},
    html::{self, Resolver as _},
};

use export::{Export, Field, Format, Kind, Node};
use properties::Schema;

pub(crate) fn outline(source: &dyn SourceTree) -> Result<Outline, ImportError> {
    let (root, plan) = read(source, &PlanOptions::default(), None)?;
    Ok(Outline {
        kind: plan.kind,
        name: plan.name,
        root,
        totals: plan.totals,
        notices: plan.notices,
    })
}

pub(crate) fn plan(
    source: &dyn SourceTree,
    options: &PlanOptions,
    ids: &mut dyn IdAllocator,
) -> Result<Plan, ImportError> {
    read(source, options, Some(ids)).map(|(_, plan)| plan)
}

fn read(
    source: &dyn SourceTree,
    options: &PlanOptions,
    ids: Option<&mut dyn IdAllocator>,
) -> Result<(OutlineNode, Plan), ImportError> {
    let export = Export::load(source)?;
    let top_level = export.child_ids(None);
    let promoted = match top_level {
        [only] => Some(only.as_str()),
        _ => None,
    };
    let mode_keys: BTreeSet<_> = export
        .nodes
        .values()
        .filter(|node| node.database)
        .map(|node| &node.key)
        .collect();
    let skip_keys: BTreeSet<_> = export
        .nodes
        .iter()
        .filter(|(id, node)| {
            Some(id.as_str()) != promoted
                && (node.database || !export.child_ids(Some(id)).is_empty())
        })
        .map(|(_, node)| &node.key)
        .collect();
    if !options.modes.keys().all(|key| mode_keys.contains(key))
        || !options.skipped.iter().all(|key| skip_keys.contains(key))
    {
        return Err(ImportError::invalid_options(
            "The selected Notion container is not in this export",
        ));
    }
    let mut build = Build::default();
    build.ids = ids;
    let mut available = BTreeSet::new();
    let mut pending: Vec<_> = top_level.iter().collect();
    while let Some(id) = pending.pop() {
        let node = &export.nodes[id];
        if options.skipped.contains(&node.key) || !available.insert(id.clone()) {
            continue;
        }
        pending.extend(export.child_ids(Some(id)));
    }
    let databases = available
        .iter()
        .filter(|id| {
            let node = &export.nodes[*id];
            node.database && options.modes.get(&node.key) != Some(&ContainerMode::Pages)
        })
        .map(|id| (id.clone(), build.id(IdRole::DataSource, &node_key(id))))
        .collect();
    let mut reader = Reader {
        source,
        export: &export,
        available,
        databases,
        build,
        relations: Vec::new(),
    };
    let root = if let Some(id) = promoted {
        reader
            .emit(id, &PlanParent::Destination, 0)?
            .ok_or_else(|| {
                ImportError::invalid_plan("The selected Notion root Page was not emitted")
            })?
    } else {
        let title = export_title(source.name());
        let key = SourcePath::root();
        let root_id = reader
            .build
            .empty_page(title, &key, PlanParent::Destination)?;
        let mut root = OutlineNode {
            key,
            title: title.to_owned(),
            kind: ContainerKind::Root,
            pages: 0,
            files: 0,
            mode: ContainerMode::Pages,
            database: None,
            skipped_by_default: false,
            children: Vec::new(),
        };
        reader.children(None, &page_parent(&root_id), &mut root, 0)?;
        root
    };
    for relation in reader.relations {
        reader.build.push(PlanItem::Relations(relation));
    }
    let plan = reader.build.finish(SourceKind::Notion, &root.title);
    Ok((root, plan))
}

fn export_title(name: &str) -> &str {
    let stem = name
        .rsplit_once("-Part-")
        .filter(|(_, part)| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        .map_or(name, |(stem, _)| stem);
    let machine_named = if let Some(id) = stem.strip_prefix("Export-") {
        export_id(id)
    } else if let Some((owner, id)) = stem.split_once("_Export-") {
        export_id(owner) && export_id(id)
    } else {
        false
    };
    if machine_named { "Notion" } else { name }
}

fn export_id(value: &str) -> bool {
    let hex = |part: &str| part.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !value.is_empty() && hex(value) {
        return true;
    }
    let mut parts = value.split('-');
    [8, 4, 4, 4, 12].into_iter().all(|length| {
        parts
            .next()
            .is_some_and(|part| part.len() == length && hex(part))
    }) && parts.next().is_none()
}

fn node_key(id: &str) -> String {
    format!("notion/{id}")
}
fn view_key(id: &str, index: usize) -> String {
    format!("notion/{id}/view-{index}")
}

struct Reader<'a, 'ids> {
    source: &'a dyn SourceTree,
    export: &'a Export,
    available: BTreeSet<String>,
    databases: BTreeMap<String, String>,
    build: Build<'ids>,
    relations: Vec<PlanRelations>,
}

impl Reader<'_, '_> {
    fn children(
        &mut self,
        id: Option<&str>,
        parent: &PlanParent,
        outline: &mut OutlineNode,
        depth: usize,
    ) -> Result<(), ImportError> {
        if depth > 128 {
            return Err(ImportError::too_large(
                "The Notion export is nested too deeply",
            ));
        }
        for child in self.export.child_ids(id) {
            if !self.available.contains(child) {
                continue;
            }
            let files = self.build.totals.files;
            if let Some(outline_node) = self.emit(child, parent, depth)? {
                outline.children.push(outline_node);
            } else {
                outline.pages += 1;
                outline.files += self.build.totals.files - files;
            }
        }
        Ok(())
    }

    fn emit(
        &mut self,
        id: &str,
        parent: &PlanParent,
        depth: usize,
    ) -> Result<Option<OutlineNode>, ImportError> {
        let node = &self.export.nodes[id];
        let children = self.export.child_ids(Some(id));
        let schema = node.database.then(|| {
            Schema::new(
                self.export,
                children,
                &self.available,
                &self.databases,
                node,
                &mut self.build,
            )
        });
        let files_before = self.build.totals.files;
        let root_page = if *parent == PlanParent::Destination {
            Some(self.page(id, parent, None)?)
        } else {
            None
        };
        let mut outline = OutlineNode {
            key: node.key.clone(),
            title: node.title.clone(),
            kind: if root_page.is_some() {
                ContainerKind::Root
            } else if node.database {
                ContainerKind::Database
            } else {
                ContainerKind::Folder
            },
            pages: 0,
            files: 0,
            mode: ContainerMode::Pages,
            database: schema
                .as_ref()
                .map(|schema| schema.suggestion(root_page.is_some())),
            skipped_by_default: false,
            children: Vec::new(),
        };
        if let Some(source_id) = self.databases.get(id).cloned() {
            let schema = schema
                .as_ref()
                .ok_or_else(|| ImportError::invalid_plan("Notion database schema is missing"))?;
            let views = self.views(id, node, schema);
            let parent = if let Some(page) = &root_page {
                page_parent(page)
            } else {
                parent.clone()
            };
            let database_id = self.build.id(IdRole::Database, &node_key(id));
            if root_page.is_none()
                && let Some((code, detail)) = &node.problem
            {
                self.build
                    .notices
                    .note(*code, &node.path, None, detail.as_deref());
            }
            self.build.totals.databases += 1;
            self.build.push(PlanItem::Database(PlanDatabase {
                id: database_id,
                data_source_id: source_id.clone(),
                parent,
                title: node.title.clone(),
                workflow: schema.workflow.clone(),
                tags: Vec::new(),
                views,
                properties: schema
                    .columns
                    .iter()
                    .filter_map(|column| column.property.clone())
                    .collect(),
                origin: origin(node),
            }));
            outline.mode = ContainerMode::Database;
            for row in children {
                if !self.available.contains(row) {
                    continue;
                }
                let row_node = &self.export.nodes[row];
                let page = self.page(
                    row,
                    &PlanParent::DataSource {
                        data_source_id: source_id.clone(),
                    },
                    Some(schema),
                )?;
                let descendants = self.export.child_ids(Some(row));
                if !descendants.is_empty() {
                    let mut row_outline = OutlineNode {
                        key: row_node.key.clone(),
                        title: row_node.title.clone(),
                        kind: ContainerKind::Folder,
                        pages: 0,
                        files: 0,
                        mode: ContainerMode::Pages,
                        database: None,
                        skipped_by_default: false,
                        children: Vec::new(),
                    };
                    self.children(Some(row), &page_parent(&page), &mut row_outline, depth + 1)?;
                    outline.children.push(row_outline);
                } else {
                    outline.pages += 1;
                }
            }
            outline.files = self.build.totals.files - files_before;
            return Ok(Some(outline));
        }
        let page = if let Some(page) = root_page {
            page
        } else {
            let page = self.page(id, parent, None)?;
            if !node.database && children.is_empty() {
                return Ok(None);
            }
            page
        };
        outline.files = self.build.totals.files - files_before;
        self.children(Some(id), &page_parent(&page), &mut outline, depth + 1)?;
        Ok(Some(outline))
    }

    fn views(&mut self, id: &str, node: &Node, schema: &Schema) -> Vec<PlanView> {
        let available = |name: &str| {
            schema
                .columns
                .iter()
                .find(|column| column.name.eq_ignore_ascii_case(name))
                .and_then(|column| {
                    if column.kind == Kind::Status {
                        return Some("status".to_owned());
                    }
                    column.property.as_ref().map(|property| property.id.clone())
                })
        };
        let shown: Vec<_> = schema
            .columns
            .iter()
            .filter_map(|column| available(&column.name))
            .take(4)
            .collect();
        let mut views: Vec<_> = node
            .views
            .iter()
            .enumerate()
            .map(|(index, view)| {
                let group_by = view
                    .board
                    .then(|| {
                        view.group.as_deref().and_then(available).or_else(|| {
                            view.group
                                .is_none()
                                .then(|| schema.workflow.as_ref().map(|_| "status".to_owned()))
                                .flatten()
                        })
                    })
                    .flatten();
                if view.board && group_by.is_none() {
                    self.build.notices.note(
                        NoticeCode::UnsupportedBlock,
                        &node.path,
                        None,
                        Some("Board grouping is unavailable"),
                    );
                }
                PlanView {
                    id: self.build.id(IdRole::View, &view_key(id, index)),
                    name: view.name.clone(),
                    layout: if group_by.is_some() {
                        PlanViewLayout::Board
                    } else {
                        PlanViewLayout::List
                    },
                    group_by,
                    shown: shown.clone(),
                }
            })
            .collect();
        if views.is_empty() {
            views.push(PlanView {
                id: self.build.id(IdRole::View, &view_key(id, 0)),
                name: "List".into(),
                layout: PlanViewLayout::List,
                group_by: None,
                shown,
            });
        }
        views
    }

    fn page(
        &mut self,
        id: &str,
        parent: &PlanParent,
        schema: Option<&Schema>,
    ) -> Result<String, ImportError> {
        let node = &self.export.nodes[id];
        let key = node_key(id);
        let page = self.build.id(IdRole::Page, &key);
        let document_id = self.build.id(IdRole::Document, &key);
        let mut resolver = Resolver {
            reader: self,
            id,
            node,
            page: &page,
        };
        let mut blocks = resolver.body();
        let mut values = Vec::new();
        let mut rows = Vec::new();
        let mut files = Vec::new();
        for field in &node.fields {
            let column = schema.and_then(|schema| {
                schema
                    .columns
                    .iter()
                    .find(|column| column.name == field.name)
            });
            let kind = column
                .map(|column| column.kind)
                .or(field.kind)
                .or_else(|| properties::named_kind(&field.name));
            match kind {
                Some(Kind::Title) => continue,
                Some(Kind::Files) => {
                    files.extend(resolver.file_fields(field));
                    if schema.is_some() {
                        continue;
                    }
                }
                Some(Kind::Relation) if schema.is_some() => {
                    resolver.relation(field, column);
                    continue;
                }
                _ => {}
            }
            if let Some(column) = column {
                if let Some(value) = column.value(field, &mut resolver.reader.build, node, &page) {
                    values.push(value);
                } else if !field.text.is_empty() {
                    rows.push((field.name.clone(), resolver.property_inline(field, kind)));
                }
                continue;
            }
            let content = resolver.property_inline(field, kind);
            if !content.is_empty() {
                rows.push((field.name.clone(), content));
            }
        }
        if let Some(table) = body::properties_table(rows) {
            blocks.insert(0, table);
        }
        resolver.reader.build.page(PlanPage {
            id: page.clone(),
            document_id,
            parent: parent.clone(),
            title: node.title.clone(),
            body: blocks,
            values,
            origin: origin(node),
        })?;
        let mut seen = BTreeSet::new();
        for (file_id, path) in files {
            if !seen.insert(path.clone()) {
                continue;
            }
            resolver
                .reader
                .build
                .push(PlanItem::FileEntry(PlanFileEntry {
                    page_id: page.clone(),
                    file_id,
                    path,
                }));
        }
        Ok(page)
    }
}

fn origin(node: &Node) -> Origin {
    let date = |kind| {
        node.fields
            .iter()
            .find(|field| field.kind.or_else(|| properties::named_kind(&field.name)) == Some(kind))
            .and_then(|field| properties::instant(&field.text))
    };
    Origin {
        path: node.path.clone(),
        source_id: node.source_id.clone(),
        created: date(Kind::Created),
        updated: date(Kind::Updated),
    }
}

struct Resolver<'a, 'reader, 'ids> {
    reader: &'a mut Reader<'reader, 'ids>,
    node: &'a Node,
    id: &'a str,
    page: &'a str,
}

impl Resolver<'_, '_, '_> {
    fn body(&mut self) -> Vec<Block> {
        if let Some((code, detail)) = &self.node.problem {
            self.notice(*code, detail.as_deref());
        }
        if self.node.format == Format::Csv
            || self
                .node
                .problem
                .as_ref()
                .is_some_and(|(code, _)| *code == NoticeCode::NoteTooLarge)
        {
            return Vec::new();
        }
        let Some(entry) = self.reader.source.entry(&self.node.path) else {
            return Vec::new();
        };
        let markup = match export::read_note(self.reader.source, entry) {
            Ok(markup) => markup,
            Err((code, detail)) => {
                if self.node.problem.is_none() {
                    self.notice(code, detail.as_deref());
                }
                return Vec::new();
            }
        };
        if self.node.format == Format::Markdown {
            let (_, content) = export::front(&markup);
            return match markdown::lower(content, self) {
                Ok(blocks) => blocks,
                Err(error) => {
                    self.notice(NoticeCode::UnreadableFile, Some(&error.to_string()));
                    vec![body::paragraph(vec![body::text(content)])]
                }
            };
        }
        let document = Html::parse_document(&markup);
        html::report_repairs(&document, self);
        let root = document.root_element();
        let article = html::select(root, "article.page, body")
            .into_iter()
            .find(|element| element.value().name() == "article")
            .or_else(|| html::select(root, "body").first().copied())
            .unwrap_or(root);
        html::blocks(article, self)
    }

    fn relation(&mut self, field: &Field, column: Option<&properties::Column>) {
        let mut targets = Vec::new();
        let mut seen = BTreeSet::new();
        for target in properties::relation_targets(self.reader.export, self.node, field) {
            if let Some(target) = target
                && self.reader.available.contains(target)
                && self.reader.export.nodes[target]
                    .parent
                    .as_ref()
                    .is_some_and(|parent| {
                        column.and_then(|column| column.relation.as_ref()) == Some(parent)
                    })
            {
                if seen.insert(target) {
                    targets.push(self.reader.build.id(IdRole::Page, &node_key(target)));
                }
            } else {
                self.notice(NoticeCode::RelationOutsideImport, Some(&field.name));
            }
        }
        if !targets.is_empty()
            && let Some(property) = column.and_then(|column| column.property.as_ref())
        {
            self.reader.relations.push(PlanRelations {
                page_id: self.page.to_owned(),
                property_id: property.id.clone(),
                target_page_ids: targets,
            });
        }
    }

    fn file_fields(&mut self, field: &Field) -> Vec<(String, String)> {
        let links: Vec<_> = if field.links.is_empty() {
            field
                .text
                .split(", ")
                .filter(|value| !value.trim().is_empty())
                .map(str::trim)
                .collect()
        } else {
            field.links.iter().map(|(href, _)| href.as_str()).collect()
        };
        links
            .into_iter()
            .filter_map(|href| match self.resolve(href, html::Use::Media) {
                html::Address::File { id, name, .. } => {
                    let path = relative_path(&self.node.path, href);
                    let path = self
                        .node
                        .path
                        .parent()
                        .and_then(|folder| {
                            let path = path.as_ref()?;
                            let parent = folder.as_str();
                            if parent.is_empty() {
                                return Some(path.as_str());
                            }
                            path.as_str().strip_prefix(parent)?.strip_prefix('/')
                        })
                        .unwrap_or(&name);
                    Some((id, path.to_owned()))
                }
                html::Address::External(url) => {
                    self.notice(NoticeCode::MissingAttachment, Some(&url));
                    None
                }
                _ => None,
            })
            .collect()
    }

    fn property_inline(&mut self, field: &Field, kind: Option<Kind>) -> Vec<Inline> {
        if matches!(kind, Some(Kind::Converted | Kind::Computed)) {
            let notice = if kind == Some(Kind::Converted) {
                NoticeCode::PropertyBecameText
            } else {
                NoticeCode::ComputedValueCopied
            };
            if !field.text.is_empty() {
                self.notice(notice, Some(&field.name));
            }
        }
        if matches!(kind, Some(Kind::Select | Kind::MultiSelect | Kind::Status))
            && !field.choices.is_empty()
        {
            return body::join_values(
                field
                    .choices
                    .iter()
                    .map(|choice| vec![body::text(&choice.title)])
                    .collect(),
            );
        }
        if matches!(kind, Some(Kind::Date | Kind::Created | Kind::Updated)) || kind.is_none() {
            let date = if matches!(kind, Some(Kind::Created | Kind::Updated)) {
                properties::instant(&field.text)
            } else {
                properties::date(&field.text)
            };
            if let Some(date) = date.and_then(|date| body::date_mention(&date)) {
                return vec![date];
            }
        }
        if kind == Some(Kind::Relation) && field.links.is_empty() {
            let values = properties::relation_targets(self.reader.export, self.node, field);
            if values.iter().all(Option::is_some) {
                return body::join_values(
                    values
                        .into_iter()
                        .flatten()
                        .map(|id| {
                            let node = &self.reader.export.nodes[id];
                            if self.reader.available.contains(id) {
                                let page = self.reader.build.id(IdRole::Page, &node_key(id));
                                vec![body::page_mention(&page)]
                            } else {
                                vec![body::text(&node.title)]
                            }
                        })
                        .collect(),
                );
            }
        }
        if !field.links.is_empty()
            && !matches!(kind, Some(Kind::Converted | Kind::Computed | Kind::Files))
            && (kind == Some(Kind::Relation)
                || field
                    .links
                    .iter()
                    .all(|(href, label)| field.text == *href || field.text == *label))
        {
            let items = field
                .links
                .iter()
                .map(|(href, label)| {
                    html::anchor(
                        vec![body::text(label)],
                        self.resolve(href, html::Use::Link),
                        html::Use::Link,
                    )
                })
                .collect();
            return body::join_values(items);
        }
        if field.text.is_empty() {
            Vec::new()
        } else {
            vec![body::text(&field.text)]
        }
    }
}

impl html::Resolver for Resolver<'_, '_, '_> {
    fn resolve(&mut self, address: &str, usage: html::Use) -> html::Address {
        let is_link = matches!(usage, html::Use::Link | html::Use::PageBlock);
        if is_link && let Some(target) = self.reader.export.target(&self.node.path, address) {
            if !self.reader.available.contains(target) {
                return self.missing(address, is_link);
            }
            let node = &self.reader.export.nodes[target];
            if usage == html::Use::PageBlock && node.parent.as_deref() == Some(self.id) {
                return html::Address::Omit;
            }
            self.reader.build.totals.links += 1;
            if self.reader.databases.contains_key(target) {
                let view = self.reader.build.id(IdRole::View, &view_key(target, 0));
                return html::Address::External(format!("nodex://views/{view}"));
            }
            let id = self.reader.build.id(IdRole::Page, &node_key(target));
            return html::Address::Page {
                id,
                title: node.title.clone(),
            };
        }
        if let Some(address) = html::external(address) {
            return html::Address::External(address);
        }
        if let Some(path) = relative_path(&self.node.path, address)
            && let Some(entry) = self
                .reader
                .source
                .entry(&path)
                .filter(|entry| entry.kind == EntryKind::File)
        {
            return self
                .reader
                .build
                .file(entry, None, &self.node.path, self.page);
        }
        self.missing(address, is_link)
    }

    fn notice(&mut self, code: NoticeCode, detail: Option<&str>) {
        self.reader
            .build
            .note(code, &self.node.path, self.page, detail);
    }
}

impl Resolver<'_, '_, '_> {
    fn missing(&mut self, address: &str, link: bool) -> html::Address {
        if link {
            self.reader.build.totals.unresolved_links += 1;
            self.notice(NoticeCode::UnresolvedLink, Some(address));
        } else {
            self.notice(NoticeCode::MissingAttachment, Some(address));
        }
        html::Address::Missing
    }
}
