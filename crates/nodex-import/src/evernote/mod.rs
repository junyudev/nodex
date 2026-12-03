//! Evernote notebook exports. The source exposes ENEX resources as ordinary virtual Files.

mod xml;

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, NaiveDateTime, SecondsFormat};
use nodex_markdown::links::encode_component;

use crate::{
    ContainerKind, ContainerMode, DatabaseSuggestion, EntryKind, IdAllocator, IdRole, ImportError,
    ImportErrorCode, NoticeCode, Origin, Outline, OutlineNode, Plan, PlanDatabase, PlanFileEntry,
    PlanItem, PlanOption, PlanOptions, PlanPage, PlanParent, PlanProperty, PlanPropertySchema,
    PlanPropertySchemaKind, PlanPropertyValue, PlanValue, PlanView, PlanViewLayout, SourceKind,
    SourcePath, SourceTree, SuggestedProperty, body,
    build::{Build, page_parent},
    html,
};

pub(crate) fn notebooks(source: &dyn SourceTree) -> Vec<SourcePath> {
    let mut paths: Vec<_> = source
        .entries()
        .iter()
        .filter(|entry| {
            entry.kind == EntryKind::File
                && entry.path.extension().as_deref() == Some("enex")
                && entry.path.parent().is_some_and(|path| path.is_root())
        })
        .map(|entry| entry.path.clone())
        .collect();
    paths.sort_by_cached_key(|path| (path.stem().to_lowercase(), path.clone()));
    paths
}

pub(crate) fn visit_resources(
    source: &dyn SourceTree,
    notebook: &SourcePath,
    mut resource: impl FnMut(&SourcePath, &[u8]) -> Result<(), ImportError>,
) -> Result<(), ImportError> {
    xml::visit(
        source,
        notebook,
        |file, bytes| resource(&file.path, bytes),
        |_| Ok(()),
    )
}

pub(crate) fn outline(source: &dyn SourceTree) -> Result<Outline, ImportError> {
    let (plan, root) = read(source, &PlanOptions::default(), None)?;
    Ok(Outline {
        kind: plan.kind,
        name: plan.name,
        totals: plan.totals,
        root,
        notices: plan.notices,
    })
}

pub(crate) fn plan(
    source: &dyn SourceTree,
    options: &PlanOptions,
    ids: &mut dyn IdAllocator,
) -> Result<Plan, ImportError> {
    read(source, options, Some(ids)).map(|(plan, _)| plan)
}

fn read(
    source: &dyn SourceTree,
    options: &PlanOptions,
    ids: Option<&mut dyn IdAllocator>,
) -> Result<(Plan, OutlineNode), ImportError> {
    let mut build = Build::default();
    build.ids = ids;
    let notebooks = notebooks(source);
    let promoted = match notebooks.as_slice() {
        [only] => Some(only),
        _ => None,
    };
    if !options.modes.keys().all(|key| notebooks.contains(key))
        || !options
            .skipped
            .iter()
            .all(|key| notebooks.contains(key) && Some(key) != promoted)
    {
        return Err(ImportError::invalid_options(
            "The selected Evernote container is not available for this choice",
        ));
    }
    let root = if let Some(notebook) = promoted {
        let mode = options.modes.get(notebook).copied().unwrap_or_default();
        let root_id = build.empty_page(notebook.stem(), notebook, PlanParent::Destination)?;
        compile_notebook(source, notebook, mode, &root_id, true, &mut build)?
    } else {
        let title = source.name();
        let key = SourcePath::root();
        let root_id = build.empty_page(title, &key, PlanParent::Destination)?;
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
        for notebook in notebooks
            .iter()
            .filter(|path| !options.skipped.contains(*path))
        {
            let mode = options.modes.get(notebook).copied().unwrap_or_default();
            root.children.push(compile_notebook(
                source, notebook, mode, &root_id, false, &mut build,
            )?);
        }
        root
    };
    Ok((build.finish(SourceKind::Evernote, &root.title), root))
}

const PROPERTIES: [(&str, PlanPropertySchema); 4] = [
    ("Source URL", PlanPropertySchema::Text),
    ("Created", PlanPropertySchema::Datetime),
    ("Updated", PlanPropertySchema::Datetime),
    ("Author", PlanPropertySchema::Text),
];

fn compile_notebook(
    source: &dyn SourceTree,
    path: &SourcePath,
    mode: ContainerMode,
    root: &str,
    is_root: bool,
    build: &mut Build<'_>,
) -> Result<OutlineNode, ImportError> {
    let key = path.as_str();
    let title = path.stem().to_owned();
    let database = mode == ContainerMode::Database;
    let mut tags = BTreeMap::new();
    let mut has_author = false;
    let container_index = build.items.len();
    let properties = PROPERTIES
        .iter()
        .map(|(name, schema)| PlanProperty {
            id: if database {
                build.id(IdRole::Property, &format!("{key}#{name}"))
            } else {
                String::new()
            },
            name: (*name).to_owned(),
            schema: schema.clone(),
            options: Vec::new(),
        })
        .collect::<Vec<_>>();
    let parent = if database {
        let database_id = build.id(IdRole::Database, key);
        let data_source_id = build.id(IdRole::DataSource, key);
        let view_id = build.id(IdRole::View, &format!("{key}#list"));
        build.totals.databases += 1;
        build.push(PlanItem::Database(PlanDatabase {
            id: database_id,
            data_source_id: data_source_id.clone(),
            parent: page_parent(root),
            title: title.clone(),
            workflow: None,
            tags: Vec::new(),
            properties: properties.clone(),
            views: vec![PlanView {
                id: view_id,
                name: "List".into(),
                layout: PlanViewLayout::List,
                group_by: None,
                shown: std::iter::once("tags".to_owned())
                    .chain(properties[..3].iter().map(|property| property.id.clone()))
                    .collect(),
            }],
            origin: Origin {
                path: path.clone(),
                ..Origin::default()
            },
        }));
        PlanParent::DataSource { data_source_id }
    } else if is_root {
        page_parent(root)
    } else {
        let container = build.empty_page(&title, path, page_parent(root))?;
        page_parent(&container)
    };
    let rows_start = build.items.len();
    let mut ordinal = 0;
    let mut pages = 0;
    let files_before = build.totals.files;
    let result = xml::visit(
        source,
        path,
        |_, _| Ok(()),
        |note| {
            ordinal += 1;
            let key = format!("{key}#note-{ordinal}");
            let page = build.id(IdRole::Page, &key);
            if note.too_large {
                build
                    .notices
                    .note(NoticeCode::NoteTooLarge, path, None, Some(&note.title));
                return Ok(());
            }
            has_author |= !note.author.trim().is_empty();
            let created = timestamp(&note.created);
            let updated = timestamp(&note.updated);
            let raw_fields = [
                (!note.source_url.trim().is_empty()).then(|| PlanPropertyValue::Text {
                    value: note.source_url.trim().to_owned(),
                }),
                created
                    .clone()
                    .map(|value| PlanPropertyValue::Datetime { value }),
                updated
                    .clone()
                    .map(|value| PlanPropertyValue::Datetime { value }),
                (!note.author.trim().is_empty()).then(|| PlanPropertyValue::Text {
                    value: note.author.trim().to_owned(),
                }),
            ];
            let origin = Origin {
                path: path.clone(),
                source_id: (!note.guid.trim().is_empty()).then(|| note.guid.trim().to_owned()),
                created,
                updated,
            };
            for (name, raw, parsed) in [
                ("Created", &note.created, &origin.created),
                ("Updated", &note.updated, &origin.updated),
            ] {
                if !raw.trim().is_empty() && parsed.is_none() {
                    build.note(NoticeCode::UnreadableFile, path, &page, Some(name));
                }
            }
            for _ in 0..note.bad_resources {
                build.note(
                    NoticeCode::UnreadableFile,
                    path,
                    &page,
                    Some("Invalid Evernote resource"),
                );
            }
            for _ in 0..note.large_resources {
                build.note(NoticeCode::FileTooLarge, path, &page, None);
            }
            let mut resolver = Resolver {
                source,
                build,
                notebook: path,
                page: &page,
                used: BTreeSet::new(),
                resources: note
                    .files
                    .iter()
                    .map(|file| (file.hash.as_str(), file))
                    .collect(),
            };
            let mut blocks = html::fragment(&xml::html_fragment(&note.content), &mut resolver);
            let mut entries = Vec::new();
            let mut names = BTreeSet::new();
            let mut paths = BTreeSet::new();
            for resource in note.files.iter().filter(|file| {
                !resolver.used.contains(&file.path) && paths.insert(file.path.clone())
            }) {
                let Some(entry) = source.entry(&resource.path) else {
                    continue;
                };
                if let html::Address::File { id, name, .. } =
                    resolver.build.file(entry, mime(resource), path, &page)
                {
                    let path = if names.insert(name.to_lowercase()) {
                        name
                    } else {
                        format!("{}/{name}", resource.hash)
                    };
                    if names.insert(path.to_lowercase()) || !path.contains('/') {
                        entries.push(PlanFileEntry {
                            page_id: page.clone(),
                            file_id: id,
                            path,
                        });
                    }
                }
            }
            let unique_tags = note
                .tags
                .iter()
                .map(|tag| tag.trim())
                .collect::<BTreeSet<_>>();
            let values =
                if database {
                    let option_ids: Vec<_> = unique_tags
                        .iter()
                        .map(|tag| {
                            tags.entry(tag.to_lowercase())
                                .or_insert_with(|| PlanOption {
                                    id: build.id(
                                        IdRole::Option,
                                        &format!("{path}#tags#{}", encode_component(tag)),
                                    ),
                                    name: (*tag).to_owned(),
                                    color: None,
                                })
                                .id
                                .clone()
                        })
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect();
                    let mut values = Vec::new();
                    if !option_ids.is_empty() {
                        values.push(PlanValue::Tags { option_ids });
                    }
                    values.extend(properties.iter().zip(raw_fields).filter_map(
                        |(property, value)| {
                            Some(PlanValue::Property {
                                property_id: property.id.clone(),
                                value: value?,
                            })
                        },
                    ));
                    values
                } else {
                    let mut rows = Vec::new();
                    if !unique_tags.is_empty() {
                        rows.push((
                            "Tags".into(),
                            body::join_values(
                                unique_tags
                                    .into_iter()
                                    .map(|tag| vec![body::text(format!("#{tag}"))])
                                    .collect(),
                            ),
                        ));
                    }
                    rows.extend(PROPERTIES.iter().zip(raw_fields).filter_map(
                        |((name, _), value)| {
                            let value = match value? {
                                PlanPropertyValue::Datetime { value } => {
                                    body::date_mention(&value).unwrap_or_else(|| body::text(value))
                                }
                                PlanPropertyValue::Text { value } if *name == "Source URL" => {
                                    html::external(&value)
                                        .map(|url| body::link(url, &value))
                                        .unwrap_or_else(|| body::text(value))
                                }
                                PlanPropertyValue::Text { value } => body::text(value),
                                _ => return None,
                            };
                            Some(((*name).to_owned(), vec![value]))
                        },
                    ));
                    if let Some(table) = body::properties_table(rows) {
                        blocks.insert(0, table);
                    }
                    Vec::new()
                };
            let title = note.title.trim();
            let document_id = build.id(IdRole::Document, &key);
            build.page(PlanPage {
                id: page,
                document_id,
                parent: parent.clone(),
                title: if title.is_empty() {
                    "Untitled".into()
                } else {
                    title.to_owned()
                },
                body: blocks,
                values,
                origin,
            })?;
            pages += 1;
            for entry in entries {
                build.push(PlanItem::FileEntry(entry));
            }
            Ok(())
        },
    );
    if let Err(error) = result {
        if !matches!(
            error.code,
            ImportErrorCode::Unreadable | ImportErrorCode::NotFound
        ) {
            return Err(error);
        }
        build
            .notices
            .note(NoticeCode::UnreadableFile, path, None, Some(&error.message));
    }
    if let Some(PlanItem::Database(item)) = build.items.get_mut(container_index) {
        item.tags = tags.into_values().collect();
        if !has_author {
            item.properties.pop();
        }
    }
    // All the notebook's Files precede its notes, in title order. File entries follow
    // their Pages even if note titles compare equal.
    build.items[rows_start..].sort_by_cached_key(|item| match item {
        PlanItem::File(_) => (0, String::new()),
        PlanItem::Page(page) => (1, page.title.to_lowercase()),
        _ => (2, String::new()),
    });
    let mut suggestions = vec![SuggestedProperty {
        name: "Tags".into(),
        kind: PlanPropertySchemaKind::Tags,
    }];
    suggestions.extend(
        PROPERTIES
            .iter()
            .filter(|(name, _)| *name != "Author" || has_author)
            .map(|(name, schema)| SuggestedProperty {
                name: (*name).into(),
                kind: schema.kind(),
            }),
    );
    Ok(OutlineNode {
        key: path.clone(),
        title,
        kind: if is_root {
            ContainerKind::Root
        } else {
            ContainerKind::Notebook
        },
        pages,
        files: build.totals.files - files_before,
        mode,
        skipped_by_default: false,
        children: Vec::new(),
        database: Some(DatabaseSuggestion {
            keeps_folder_page: is_root,
            tracks_work: false,
            properties: suggestions,
        }),
    })
}

fn timestamp(value: &str) -> Option<String> {
    let date = NaiveDateTime::parse_from_str(value.trim(), "%Y%m%dT%H%M%SZ")
        .ok()
        .map(|date| date.and_utc())
        .or_else(|| {
            DateTime::parse_from_rfc3339(value.trim())
                .ok()
                .map(|date| date.to_utc())
        })?;
    Some(date.to_rfc3339_opts(SecondsFormat::Secs, true))
}

fn mime(resource: &xml::Resource) -> Option<&str> {
    (!resource.mime.is_empty()).then_some(resource.mime.as_str())
}

struct Resolver<'a, 'ids> {
    source: &'a dyn SourceTree,
    build: &'a mut Build<'ids>,
    notebook: &'a SourcePath,
    page: &'a str,
    resources: BTreeMap<&'a str, &'a xml::Resource>,
    used: BTreeSet<SourcePath>,
}

impl html::Resolver for Resolver<'_, '_> {
    fn resolve(&mut self, address: &str, usage: html::Use) -> html::Address {
        if usage == html::Use::Media {
            if let Some(resource) = self.resources.get(address.to_ascii_lowercase().as_str())
                && let Some(entry) = self.source.entry(&resource.path)
            {
                self.used.insert(resource.path.clone());
                return self
                    .build
                    .file(entry, mime(resource), self.notebook, self.page);
            }
            self.notice(NoticeCode::MissingAttachment, Some(address));
            return html::Address::Missing;
        }
        if let Some(address) = html::external(address) {
            return html::Address::External(address);
        }
        self.notice(
            if usage == html::Use::Image {
                NoticeCode::MissingAttachment
            } else {
                NoticeCode::UnresolvedLink
            },
            Some(address),
        );
        html::Address::Missing
    }

    fn notice(&mut self, code: NoticeCode, detail: Option<&str>) {
        self.build.note(code, self.notebook, self.page, detail);
    }
}
