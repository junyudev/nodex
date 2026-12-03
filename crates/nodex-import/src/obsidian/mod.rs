//! Obsidian vaults and plain Markdown folders.

mod body;
mod database;
mod drawing;
mod lz_string;
mod resolve;
mod vault;

use std::collections::{BTreeMap, BTreeSet};

use nodex_markdown::Block;
use serde_json::{Value, json};

use self::body::{Audit, Identities, Renderer, anchor_target, origin};
use self::database::{Database, Schema};
use self::resolve::{Kind, Links};
use self::vault::{Vault, natural};
use crate::{
    ContainerKind, ContainerMode, IdAllocator, IdRole, ImportError, MAX_IMPORT_PAGES, NoticeCode,
    Origin, Outline, OutlineNode, Plan, PlanCanvas, PlanFile, PlanFileEntry, PlanItem, PlanOptions,
    PlanPage, PlanParent, PlanRelations, SourceKind, SourcePath, SourceTree,
};

pub(crate) use drawing::open_embedded_image;

pub(crate) fn outline(source: &dyn SourceTree, kind: SourceKind) -> Result<Outline, ImportError> {
    let vault = Vault::read(source, kind, &PlanOptions::default())?;
    let links = vault.links();
    let mut audit = Audit::default();
    report_read_issues(&vault, None, &BTreeMap::new(), &mut audit);
    let root = SourcePath::root();
    let mut renderer = Renderer {
        vault: &vault,
        links: &links,
        ids: None,
        audit: &mut audit,
    };
    for path in vault.notes.keys() {
        renderer.note(path, false);
    }
    for path in vault.drawings.keys() {
        render_drawing(path, &vault, &links, None, None, &mut audit);
    }
    let mut paths = preorder(&vault);
    let page_count = paths.len() + vault.notes.len()
        - vault
            .folders
            .values()
            .filter(|folder| folder.lead.is_some())
            .count();
    if page_count > MAX_IMPORT_PAGES {
        return Err(vault::too_many_pages());
    }
    audit.totals.pages = page_count as u32;
    let embedded = vault
        .drawings
        .values()
        .flat_map(|drawing| drawing.embedded.values());
    audit.totals.files = (vault.files.len() + embedded.clone().count()) as u32;
    audit.totals.file_bytes = vault.files.values().map(|file| file.size).sum::<u64>()
        + embedded.map(|image| image.size).sum::<u64>();
    audit.totals.canvases = vault.drawings.len() as u32;
    let mut nodes = BTreeMap::new();
    while let Some(path) = paths.pop() {
        let folder = &vault.folders[path];
        let children = folder
            .folders
            .iter()
            .filter_map(|child| nodes.remove(child))
            .collect();
        let (title, kind) = if path.is_root() {
            (source.name(), ContainerKind::Root)
        } else {
            (path.file_name(), ContainerKind::Folder)
        };
        nodes.insert(
            path,
            OutlineNode {
                key: path.clone(),
                title: title.into(),
                kind,
                pages: folder.notes.len() as u32,
                files: folder.direct_files,
                mode: ContainerMode::Pages,
                database: (!path.is_root())
                    .then(|| Schema::suggest(&vault, folder, &links))
                    .flatten(),
                skipped_by_default: vault.templates.as_ref() == Some(path),
                children,
            },
        );
    }
    Ok(Outline {
        kind,
        name: source.name().into(),
        root: nodes.remove(&root).expect("root folder"),
        totals: audit.totals,
        notices: audit.notices.into_vec(),
    })
}

pub(crate) fn plan(
    source: &dyn SourceTree,
    kind: SourceKind,
    options: &PlanOptions,
    allocator: &mut dyn IdAllocator,
) -> Result<Plan, ImportError> {
    let root = SourcePath::root();
    if options.skipped.contains(&root) || options.modes.get(&root) == Some(&ContainerMode::Database)
    {
        return Err(ImportError::invalid_options(
            "The import root must be a Page",
        ));
    }

    let vault = Vault::read(source, kind, options)?;
    let links = vault.links();
    let paths = preorder(&vault);
    let database_paths = paths
        .iter()
        .copied()
        .filter(|path| options.modes.get(path) == Some(&ContainerMode::Database))
        .collect::<BTreeSet<_>>();
    // The review counts the folder Page from the source shape, even when its subfolders
    // are all left out of this import.
    let skipped_parents: BTreeSet<_> = options
        .skipped
        .iter()
        .filter_map(SourcePath::parent)
        .collect();
    let replaced_folders: BTreeSet<_> = database_paths
        .iter()
        .copied()
        .filter(|path| {
            !vault.folders[*path].keeps_folder_page() && !skipped_parents.contains(*path)
        })
        .collect();
    let mut ids = Identities::default();
    let mut owners: BTreeMap<SourcePath, String> = BTreeMap::new();
    for path in &paths {
        let folder = &vault.folders[*path];
        if replaced_folders.contains(path) {
            let parent = path.parent().unwrap_or_default();
            owners.insert((*path).clone(), owners[&parent].clone());
        } else {
            owners.insert((*path).clone(), allocator.id(IdRole::Page, path.as_str()));
        }
        if let Some(lead) = &folder.lead {
            ids.pages.insert(lead.clone(), owners[*path].clone());
        }
        for note in &folder.notes {
            ids.pages
                .insert(note.clone(), allocator.id(IdRole::Page, note.as_str()));
        }
        for drawing in &folder.drawings {
            ids.drawings.insert(
                drawing.clone(),
                allocator.id(IdRole::Canvas, drawing.as_str()),
            );
        }
    }
    for (path, note) in &vault.notes {
        for key in note.body.anchor_blocks.values() {
            let id = allocator.id(IdRole::Block, &format!("{path}#{key}"));
            ids.anchors.insert((path.clone(), key.clone()), id);
        }
    }
    let mut files = vault
        .files
        .iter()
        .map(|(path, file)| {
            let id = allocator.id(IdRole::File, path.as_str());
            ids.files.insert(path.clone(), id.clone());
            PlanItem::File(PlanFile {
                id,
                path: path.clone(),
                name: path.file_name().into(),
                mime: file.mime.map(str::to_owned),
                size: file.size,
                origin: origin(path, None),
            })
        })
        .collect::<Vec<_>>();

    for (path, drawing) in &vault.drawings {
        for (slot, image) in &drawing.embedded {
            let Some(file_path) = drawing::embedded_path(path, slot) else {
                continue;
            };
            let id = allocator.id(IdRole::File, file_path.as_str());
            ids.files.insert(file_path.clone(), id.clone());
            files.push(PlanItem::File(PlanFile {
                id,
                path: file_path,
                name: format!(
                    "{}-{}.{}",
                    drawing::title(path),
                    slot.replace(['/', '\\'], "-"),
                    image.extension
                ),
                mime: Some(image.mime.clone()),
                size: image.size,
                origin: Origin {
                    path: path.clone(),
                    source_id: Some(slot.clone()),
                    ..Origin::default()
                },
            }));
        }
    }

    let mut audit = Audit::default();
    report_read_issues(&vault, Some(&ids), &owners, &mut audit);
    let mut planner = Planner {
        renderer: Renderer {
            vault: &vault,
            links: &links,
            ids: Some(&ids),
            audit: &mut audit,
        },
        ids: &ids,
        allocator,
        items: Vec::new(),
        relations: Vec::new(),
    };
    planner.walk(
        source.name(),
        &root,
        &database_paths,
        &replaced_folders,
        &owners,
    )?;
    let Planner {
        items, relations, ..
    } = planner;
    let mut items = sort_placements(items, &owners, &replaced_folders);

    // Files without a folder Page go to the nearest ancestor Page.
    for path in vault
        .files
        .keys()
        .filter(|path| !audit.used_files.contains(*path))
    {
        let mut folder = vault.nearest_folder(path);
        while replaced_folders.contains(&folder) {
            folder = folder.parent().unwrap_or_default();
        }
        let relative = if folder.is_root() {
            path.as_str()
        } else {
            &path.as_str()[folder.as_str().len() + 1..]
        };
        items.push(PlanItem::FileEntry(PlanFileEntry {
            page_id: owners[&folder].clone(),
            file_id: ids.files[path].clone(),
            path: relative.into(),
        }));
    }
    items.extend(relations.into_iter().map(PlanItem::Relations));
    for item in &mut items {
        if let PlanItem::Page(page) = item {
            body::drop_unused_ids(&mut page.body, &audit.used_blocks);
        }
    }
    audit.totals.files = files.len() as u32;
    audit.totals.file_bytes = files
        .iter()
        .filter_map(|item| match item {
            PlanItem::File(file) => Some(file.size),
            _ => None,
        })
        .sum();
    let root_files: BTreeSet<_> = match items.first() {
        Some(PlanItem::Page(page)) => crate::plan::body_file_ids(&page.body).collect(),
        _ => unreachable!("the root Page is planned first"),
    };
    let (root_files, other_files): (Vec<_>, Vec<_>) = files
        .into_iter()
        .partition(|item| item.id().is_some_and(|id| root_files.contains(id)));
    items.splice(1..1, other_files);
    items.splice(..0, root_files);

    Ok(Plan {
        kind,
        name: source.name().into(),
        items,
        totals: audit.totals,
        notices: audit.notices.into_vec(),
    })
}

/// Sort by the effective parent, which can differ from the source folder for a Database.
fn sort_placements(
    items: Vec<PlanItem>,
    owners: &BTreeMap<SourcePath, String>,
    replaced_folders: &BTreeSet<&SourcePath>,
) -> Vec<PlanItem> {
    let total = items.len();
    let mut items = items.into_iter();
    let Some(root) = items.next() else {
        return Vec::new();
    };
    let folders = owners.values().collect::<BTreeSet<_>>();
    let mut by_parent = BTreeMap::<String, Vec<PlanItem>>::new();
    for item in items {
        let parent = match &item {
            PlanItem::Page(page) => &page.parent,
            PlanItem::Database(database) => &database.parent,
            PlanItem::Canvas(canvas) => &canvas.parent,
            _ => unreachable!("only new documents have placements"),
        };
        let owner = match parent {
            PlanParent::Page { page_id } => page_id,
            PlanParent::DataSource { data_source_id } => data_source_id,
            PlanParent::Destination => unreachable!("the root already has its placement"),
        };
        by_parent.entry(owner.clone()).or_default().push(item);
    }
    let mut ordered = Vec::with_capacity(total);
    let mut stack = vec![root];
    while let Some(parent) = stack.pop() {
        let parent_id = match &parent {
            PlanItem::Page(page) => &page.id,
            PlanItem::Database(database) => &database.data_source_id,
            _ => {
                ordered.push(parent);
                continue;
            }
        };
        if let Some(mut children) = by_parent.remove(parent_id) {
            children.sort_by(|a, b| {
                let (a_group, a_title, a_path) = placement_key(a, &folders, replaced_folders);
                let (b_group, b_title, b_path) = placement_key(b, &folders, replaced_folders);
                a_group
                    .cmp(&b_group)
                    .then_with(|| natural(a_title, b_title))
                    .then(a_path.cmp(b_path))
            });
            stack.extend(children.into_iter().rev());
        }
        ordered.push(parent);
    }
    ordered
}

// Put a folder Page's own Database before its nested folders, notes and drawings.
fn placement_key<'a>(
    item: &'a PlanItem,
    folders: &BTreeSet<&String>,
    replaced_folders: &BTreeSet<&SourcePath>,
) -> (u8, &'a str, &'a SourcePath) {
    match item {
        PlanItem::Page(page) => (
            1 + u8::from(!folders.contains(&page.id)),
            &page.title,
            &page.origin.path,
        ),
        PlanItem::Canvas(canvas) => (2, &canvas.title, &canvas.origin.path),
        PlanItem::Database(database) => (
            u8::from(replaced_folders.contains(&database.origin.path)),
            &database.title,
            &database.origin.path,
        ),
        _ => unreachable!("only new documents have placements"),
    }
}

fn preorder(vault: &Vault) -> Vec<&SourcePath> {
    let mut stack = vec![vault.folders.first_key_value().expect("root folder").0];
    let mut paths = Vec::new();
    while let Some(path) = stack.pop() {
        paths.push(path);
        stack.extend(vault.folders[path].folders.iter().rev());
    }
    paths
}

struct Planner<'a, 'b> {
    renderer: Renderer<'a, 'b>,
    ids: &'a Identities,
    allocator: &'b mut dyn IdAllocator,
    items: Vec<PlanItem>,
    relations: Vec<PlanRelations>,
}

enum Work<'a> {
    Folder(&'a SourcePath, PlanParent),
    Contents(&'a SourcePath, PlanParent, Option<Box<Database>>),
}

impl<'a> Planner<'a, '_> {
    fn walk(
        &mut self,
        name: &str,
        root: &'a SourcePath,
        database_paths: &BTreeSet<&SourcePath>,
        replaced_folders: &BTreeSet<&SourcePath>,
        owners: &BTreeMap<SourcePath, String>,
    ) -> Result<(), ImportError> {
        let mut stack = vec![Work::Folder(root, PlanParent::Destination)];
        while let Some(work) = stack.pop() {
            let vault = self.renderer.vault;
            match work {
                Work::Folder(path, parent) => {
                    let folder = &vault.folders[path];
                    let host = if replaced_folders.contains(path) {
                        parent
                    } else {
                        let title = if path.is_root() {
                            name
                        } else {
                            path.file_name()
                        };
                        let page_id = &owners[path];
                        self.page(
                            page_id,
                            path,
                            folder.lead.as_ref(),
                            title,
                            parent,
                            Vec::new(),
                        )?;
                        PlanParent::Page {
                            page_id: page_id.clone(),
                        }
                    };
                    let database = database_paths.contains(path).then(|| {
                        let database = Database::new(
                            vault,
                            path,
                            host.clone(),
                            self.renderer.links,
                            self.allocator,
                        );
                        self.items.push(PlanItem::Database(database.plan.clone()));
                        self.renderer.audit.totals.databases += 1;
                        Box::new(database)
                    });
                    stack.push(Work::Contents(path, host.clone(), database));
                    for child in folder.folders.iter().rev() {
                        stack.push(Work::Folder(child, host.clone()));
                    }
                }
                Work::Contents(path, parent, db) => self.contents(path, &parent, db.as_deref())?,
            }
        }
        Ok(())
    }

    fn contents(
        &mut self,
        path: &'a SourcePath,
        parent: &PlanParent,
        database: Option<&Database>,
    ) -> Result<(), ImportError> {
        let vault = self.renderer.vault;
        let folder = &vault.folders[path];
        let mut children = folder
            .notes
            .iter()
            .chain(&folder.drawings)
            .collect::<Vec<_>>();
        children.sort_by(|a, b| natural(drawing::title(a), drawing::title(b)).then(a.cmp(b)));
        for child in children {
            if vault.drawings.contains_key(child) {
                let PlanParent::Page { page_id } = parent else {
                    unreachable!("Canvas owner is a Page")
                };
                let (elements, files) = render_drawing(
                    child,
                    vault,
                    self.renderer.links,
                    Some(self.ids),
                    Some(page_id),
                    self.renderer.audit,
                );
                self.items.push(PlanItem::Canvas(PlanCanvas {
                    id: self.ids.drawings[child].clone(),
                    parent: parent.clone(),
                    title: drawing::title(child).into(),
                    elements,
                    files,
                    origin: origin(child, None),
                }));
                self.renderer.audit.totals.canvases += 1;
                continue;
            }
            let (parent, values) = match database {
                Some(database) => (
                    PlanParent::DataSource {
                        data_source_id: database.plan.data_source_id.clone(),
                    },
                    database.values(
                        vault,
                        child,
                        self.renderer.links,
                        &self.ids.pages,
                        &mut self.relations,
                    ),
                ),
                None => (parent.clone(), Vec::new()),
            };
            self.page(
                &self.ids.pages[child],
                child,
                Some(child),
                child.stem(),
                parent,
                values,
            )?;
        }
        Ok(())
    }

    fn page(
        &mut self,
        id: &str,
        path: &'a SourcePath,
        note: Option<&'a SourcePath>,
        title: &str,
        parent: PlanParent,
        values: Vec<crate::PlanValue>,
    ) -> Result<(), ImportError> {
        if self.renderer.audit.totals.pages as usize >= MAX_IMPORT_PAGES {
            return Err(vault::too_many_pages());
        }
        let row = matches!(parent, PlanParent::DataSource { .. });
        let body = note.map_or_else(
            || vec![Block::empty_paragraph()],
            |note| self.renderer.note(note, row),
        );
        self.items.push(PlanItem::Page(PlanPage {
            id: id.into(),
            document_id: self.allocator.id(IdRole::Document, path.as_str()),
            parent,
            title: title.into(),
            body,
            values,
            origin: origin(
                note.unwrap_or(path),
                note.and_then(|note| self.renderer.vault.notes.get(note)),
            ),
        }));
        self.renderer.audit.totals.pages += 1;
        Ok(())
    }
}

fn report_read_issues(
    vault: &Vault,
    ids: Option<&Identities>,
    owners: &BTreeMap<SourcePath, String>,
    audit: &mut Audit,
) {
    for (path, issues) in &vault.issues {
        let page_id = ids
            .and_then(|ids| ids.pages.get(path))
            .or_else(|| owners.get(&vault.nearest_folder(path)))
            .map(String::as_str);
        for (code, detail) in issues {
            audit.notices.note(*code, path, page_id, detail.as_deref());
        }
    }
}

fn render_drawing<'a>(
    path: &'a SourcePath,
    vault: &'a Vault,
    links: &Links<'a>,
    ids: Option<&Identities>,
    owner: Option<&str>,
    audit: &mut Audit,
) -> (Value, BTreeMap<String, String>) {
    let drawing = &vault.drawings[path];
    for detail in &drawing.approximations {
        audit
            .notices
            .note(NoticeCode::UnsupportedBlock, path, owner, Some(detail));
    }
    let mut files = BTreeMap::new();
    let mut elements = drawing.elements.clone();
    for element in &mut elements {
        let image = element["type"].as_str() == Some("image");
        let slot = element[if image { "fileId" } else { "id" }]
            .as_str()
            .map(str::to_owned);
        let Some(slot) = slot else {
            if image {
                let label = element["id"].as_str().unwrap_or("Image").to_owned();
                audit
                    .notices
                    .note(NoticeCode::MissingAttachment, path, owner, Some(&label));
                drawing::missing_image(element, &label);
            }
            continue;
        };
        if image && drawing.embedded.contains_key(&slot) {
            if let Some(ids) = ids
                && let Some(file) =
                    drawing::embedded_path(path, &slot).and_then(|path| ids.files.get(&path))
            {
                files.insert(slot, file.clone());
            }
            continue;
        }
        let asset = drawing.assets.get(&slot);
        if !image && asset.is_none() {
            continue;
        }
        let name = asset.map(|asset| asset.path.as_str());
        let target = name.and_then(|name| {
            if path.extension().as_deref() == Some("canvas") {
                links.source_path(name)
            } else {
                links.lookup(path, name, false)
            }
        });
        match target {
            Some(target) if target.kind == Kind::File && vault.files[target.path].image() => {
                audit.used_files.insert(target.path.clone());
                if let Some(ids) = ids {
                    files.insert(slot.clone(), ids.files[target.path].clone());
                }
                if !image {
                    drawing::set_image(element, &slot);
                }
            }
            Some(target) if !image => {
                let href = match target.kind {
                    Kind::Note => {
                        let block = asset.and_then(|asset| asset.fragment.as_deref()).and_then(
                            |fragment| {
                                let block = anchor_target(
                                    vault,
                                    ids,
                                    target.path,
                                    fragment,
                                    Some(&mut audit.used_blocks),
                                );
                                if block.is_none() {
                                    audit.totals.unresolved_links += 1;
                                    let detail = format!("{}#{fragment}", target.path);
                                    audit.notices.note(
                                        NoticeCode::UnresolvedLink,
                                        path,
                                        owner,
                                        Some(&detail),
                                    );
                                }
                                block
                            },
                        );
                        ids.and_then(|ids| ids.pages.get(target.path))
                            .map(|id| crate::body::page_url(id, block))
                    }
                    // A text card cannot open an attachment. Leave it available in Files.
                    Kind::File => None,
                    Kind::Drawing => ids
                        .and_then(|ids| ids.drawings.get(target.path))
                        .map(|id| crate::body::page_url(id, None)),
                };
                if let Some(href) = href {
                    element["link"] = json!(href);
                }
                audit
                    .notices
                    .note(NoticeCode::UnsupportedEmbed, path, owner, name);
            }
            _ => {
                let detail = name.unwrap_or(slot.as_str());
                audit
                    .notices
                    .note(NoticeCode::MissingAttachment, path, owner, Some(detail));
                if image {
                    drawing::missing_image(element, detail);
                }
            }
        }
    }
    (Value::Array(elements), files)
}
