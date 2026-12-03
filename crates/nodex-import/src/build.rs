//! Shared plan emission. The outline runs the same conversion with no allocator or plan items.

use std::collections::BTreeSet;

use crate::{
    IdAllocator, IdRole, ImportError, MAX_IMPORT_FILE_BYTES, MAX_IMPORT_PAGES, NoticeCode, Notices,
    Origin, Plan, PlanFile, PlanItem, PlanPage, PlanParent, SourceEntry, SourceKind, SourcePath,
    Totals, html,
};

#[derive(Default)]
pub(crate) struct Build<'a> {
    pub ids: Option<&'a mut dyn IdAllocator>,
    pub items: Vec<PlanItem>,
    pub totals: Totals,
    pub notices: Notices,
    files: BTreeSet<SourcePath>,
}

impl Build<'_> {
    pub fn id(&mut self, role: IdRole, key: &str) -> String {
        self.ids
            .as_mut()
            .map(|ids| ids.id(role, key))
            .unwrap_or_default()
    }

    pub fn note(&mut self, code: NoticeCode, path: &SourcePath, page: &str, detail: Option<&str>) {
        self.notices
            .note(code, path, self.ids.as_ref().map(|_| page), detail);
    }

    pub fn push(&mut self, item: PlanItem) {
        if self.ids.is_some() {
            self.items.push(item);
        }
    }

    pub fn page(&mut self, mut page: PlanPage) -> Result<(), ImportError> {
        self.totals.pages += 1;
        if self.totals.pages as usize > MAX_IMPORT_PAGES {
            return Err(ImportError::too_large(
                "The import would create too many Pages",
            ));
        }
        if page.body.is_empty() {
            page.body.push(crate::body::paragraph(Vec::new()));
        }
        nodex_markdown::normalize_blocks(&mut page.body);
        self.push(PlanItem::Page(page));
        Ok(())
    }

    pub fn empty_page(
        &mut self,
        title: &str,
        path: &SourcePath,
        parent: PlanParent,
    ) -> Result<String, ImportError> {
        let id = self.id(IdRole::Page, path.as_str());
        let document_id = self.id(IdRole::Document, path.as_str());
        self.page(PlanPage {
            id: id.clone(),
            document_id,
            parent,
            title: title.to_owned(),
            body: Vec::new(),
            values: Vec::new(),
            origin: Origin {
                path: path.clone(),
                ..Origin::default()
            },
        })?;
        Ok(id)
    }

    pub fn file(
        &mut self,
        entry: &SourceEntry,
        mime: Option<&str>,
        location: &SourcePath,
        page: &str,
    ) -> html::Address {
        if entry.size > MAX_IMPORT_FILE_BYTES {
            self.note(
                NoticeCode::FileTooLarge,
                location,
                page,
                Some(entry.path.as_str()),
            );
            return html::Address::Missing;
        }
        let id = self.id(IdRole::File, entry.path.as_str());
        let name = entry.path.file_name().to_owned();
        let mime = mime.map(str::to_owned);
        if self.files.insert(entry.path.clone()) {
            self.totals.files += 1;
            self.totals.file_bytes += entry.size;
            self.push(PlanItem::File(PlanFile {
                id: id.clone(),
                path: entry.path.clone(),
                name: name.clone(),
                mime: mime.clone(),
                size: entry.size,
                origin: Origin {
                    path: entry.path.clone(),
                    ..Origin::default()
                },
            }));
        }
        html::Address::File {
            id,
            name,
            mime,
            bytes: entry.size,
        }
    }

    pub fn finish(self, kind: SourceKind, name: &str) -> Plan {
        Plan {
            kind,
            name: name.to_owned(),
            items: self.items,
            totals: self.totals,
            notices: self.notices.into_vec(),
        }
    }
}

pub(crate) fn page_parent(page: &str) -> PlanParent {
    PlanParent::Page {
        page_id: page.to_owned(),
    }
}

/// A source link can walk up to the root, but never leaves the source.
pub(crate) fn relative_path(from: &SourcePath, href: &str) -> Option<SourcePath> {
    let encoded = href.split(['?', '#']).next()?;
    let decoded = nodex_markdown::links::decode_component(encoded)?;
    if decoded.is_empty() || decoded.starts_with(['/', '\\']) || decoded.contains([':', '\0']) {
        return None;
    }
    let folder = from.parent()?;
    let mut segments: Vec<_> = folder.segments().collect();
    for segment in decoded.split(['/', '\\']) {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop()?;
            }
            segment => segments.push(segment),
        }
    }
    SourcePath::new(&segments.join("/"))
}
