use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;

use serde_json::Value;

use super::{
    drawing,
    resolve::{Kind, Links},
};
use crate::markdown::{
    dialect::{self, Issues, Parsed, folded},
    frontmatter::{self, Property},
};
use crate::{
    EntryKind, ImportError, MAX_IMPORT_FILE_BYTES, MAX_IMPORT_PAGES, MAX_NOTE_BYTES, NoticeCode,
    PlanOptions, SourceKind, SourcePath, SourceTree,
};

#[derive(Default)]
pub(super) struct Folder {
    pub lead: Option<SourcePath>,
    pub folders: Vec<SourcePath>,
    pub notes: Vec<SourcePath>,
    pub drawings: Vec<SourcePath>,
    pub direct_files: u32,
}

impl Folder {
    pub fn keeps_folder_page(&self) -> bool {
        self.lead.is_some() || !self.folders.is_empty()
    }
}

pub(super) struct Note {
    pub properties: Vec<Property>,
    pub body: Parsed,
}

impl Note {
    pub fn field(&self, key: &str) -> Option<&frontmatter::Value> {
        self.properties
            .iter()
            .find(|p| p.key == key)
            .map(|p| &p.value)
    }
}

pub(super) struct File {
    pub size: u64,
    pub mime: Option<&'static str>,
}

impl File {
    pub fn image(&self) -> bool {
        self.mime.is_some_and(|mime| mime.starts_with("image/"))
    }
}

pub(super) struct Vault {
    pub folders: BTreeMap<SourcePath, Folder>,
    pub notes: BTreeMap<SourcePath, Note>,
    pub files: BTreeMap<SourcePath, File>,
    pub drawings: BTreeMap<SourcePath, drawing::Drawing>,
    pub templates: Option<SourcePath>,
    pub issues: BTreeMap<SourcePath, Issues>,
    attachment_folder: Option<String>,
}

impl Vault {
    pub fn read(
        source: &dyn SourceTree,
        kind: SourceKind,
        options: &PlanOptions,
    ) -> Result<Self, ImportError> {
        let obsidian = kind == SourceKind::Obsidian;
        let mut vault = Self {
            folders: BTreeMap::from([(SourcePath::root(), Folder::default())]),
            notes: BTreeMap::new(),
            files: BTreeMap::new(),
            drawings: BTreeMap::new(),
            templates: None,
            issues: BTreeMap::new(),
            attachment_folder: None,
        };
        if obsidian {
            vault.templates = vault
                .setting(source, ".obsidian/templates.json", "folder")
                .and_then(|name| SourcePath::new(&name))
                .or_else(|| SourcePath::new("Templates"));
            vault.attachment_folder = vault
                .setting(source, ".obsidian/app.json", "attachmentFolderPath")
                .filter(|folder| !folder.is_empty() && folder != "/")
                .map(|folder| {
                    if folder.starts_with('.') {
                        folder
                    } else {
                        format!("/{folder}")
                    }
                });
        }

        let skipped_leads = skipped_leads(source, &options.skipped);
        for entry in source.entries() {
            let path = &entry.path;
            if entry.kind != EntryKind::File
                || excluded(path, &options.skipped)
                || skipped_leads.contains(path)
            {
                continue;
            }
            let extension = path.extension();
            let is_drawing = extension.as_deref() == Some("canvas")
                || path
                    .as_str()
                    .to_ascii_lowercase()
                    .ends_with(".excalidraw.md");
            let is_note = matches!(extension.as_deref(), Some("md" | "markdown")) && !is_drawing;
            if !is_note && !is_drawing {
                if entry.size > MAX_IMPORT_FILE_BYTES {
                    vault.issue(path, NoticeCode::FileTooLarge, None);
                } else {
                    vault.files.insert(
                        path.clone(),
                        File {
                            size: entry.size,
                            mime: extension.as_deref().and_then(mime),
                        },
                    );
                }
                continue;
            }
            if entry.size > MAX_NOTE_BYTES {
                vault.issue(path, NoticeCode::NoteTooLarge, None);
                continue;
            }
            let text = match read_text(source, path) {
                Ok(text) => text,
                Err(detail) => {
                    vault.issue(
                        path,
                        if is_drawing {
                            NoticeCode::UnreadableDrawing
                        } else {
                            NoticeCode::UnreadableFile
                        },
                        Some(detail),
                    );
                    continue;
                }
            };
            if is_drawing {
                match drawing::read(path, &text) {
                    Ok(drawing) => {
                        vault.drawings.insert(path.clone(), drawing);
                    }
                    Err(detail) => vault.issue(path, NoticeCode::UnreadableDrawing, Some(detail)),
                }
                continue;
            }
            let (body, properties) = frontmatter::read(&text);
            let (properties, body) = match properties {
                Ok(properties) => (properties, body),
                Err(detail) => {
                    vault.issue(
                        path,
                        NoticeCode::UnsupportedBlock,
                        Some(format!("Frontmatter: {detail}")),
                    );
                    (Vec::new(), text.as_str())
                }
            };
            let mut issues = Vec::new();
            let body = dialect::read(body, &mut issues);
            if !issues.is_empty() {
                vault.issues.entry(path.clone()).or_default().extend(issues);
            }
            vault.notes.insert(path.clone(), Note { properties, body });
            if vault.notes.len() > MAX_IMPORT_PAGES {
                return Err(too_many_pages());
            }
        }
        vault.organize(source.name())?;
        Ok(vault)
    }

    fn setting(&mut self, source: &dyn SourceTree, file: &str, key: &str) -> Option<String> {
        let path = SourcePath::new(file)?;
        source.entry(&path)?;
        let json = read_text(source, &path).and_then(|text| {
            serde_json::from_str::<Value>(&text).map_err(|error| error.to_string())
        });
        match json {
            Ok(json) => json.get(key).and_then(Value::as_str).map(str::to_owned),
            Err(error) => {
                self.issue(&path, NoticeCode::UnreadableFile, Some(error));
                None
            }
        }
    }

    fn issue(&mut self, path: &SourcePath, code: NoticeCode, detail: Option<String>) {
        self.issues
            .entry(path.clone())
            .or_default()
            .push((code, detail));
    }

    fn organize(&mut self, name: &str) -> Result<(), ImportError> {
        for path in self.notes.keys() {
            let mut parent = path.parent();
            while let Some(folder) = parent {
                parent = folder.parent();
                if self.folders.contains_key(&folder) {
                    break;
                }
                self.folders.insert(folder, Folder::default());
                if self.folders.len() > MAX_IMPORT_PAGES {
                    return Err(too_many_pages());
                }
            }
        }
        let mut leads = BTreeSet::new();
        let folders = self.folders.keys().cloned().collect::<Vec<_>>();
        let local_notes =
            self.notes
                .keys()
                .fold(BTreeMap::<_, Vec<_>>::new(), |mut groups, path| {
                    groups
                        .entry(path.parent().unwrap_or_default())
                        .or_default()
                        .push(path);
                    groups
                });
        for path in &folders {
            let title = folded(if path.is_root() {
                name
            } else {
                path.file_name()
            });
            let matching = |key: &SourcePath| {
                local_notes
                    .get(key)
                    .into_iter()
                    .flatten()
                    .find(|note| folded(note.stem()) == title && !leads.contains(**note))
                    .copied()
            };
            let parent = path.parent();
            let lead = matching(path).or_else(|| parent.as_ref().and_then(matching));
            if let Some(lead) = lead {
                leads.insert(lead.clone());
                self.folders.get_mut(path).expect("listed folder").lead = Some(lead.clone());
            }
            if let Some(parent) = parent {
                self.folders
                    .get_mut(&parent)
                    .expect("ancestor folder")
                    .folders
                    .push(path.clone());
            }
        }
        for path in self.notes.keys().filter(|path| !leads.contains(*path)) {
            self.folders
                .get_mut(&path.parent().unwrap_or_default())
                .expect("note folder")
                .notes
                .push(path.clone());
        }
        for (path, drawing) in &self.drawings {
            let owner = self.nearest_folder(path);
            let folder = self.folders.get_mut(&owner).expect("drawing owner");
            folder.drawings.push(path.clone());
            folder.direct_files += drawing.embedded.len() as u32;
        }
        for path in self.files.keys() {
            let owner = self.nearest_folder(path);
            self.folders
                .get_mut(&owner)
                .expect("file owner")
                .direct_files += 1;
        }
        for folder in self.folders.values_mut() {
            folder
                .folders
                .sort_by(|a, b| natural(a.file_name(), b.file_name()).then(a.cmp(b)));
            folder
                .notes
                .sort_by(|a, b| natural(a.stem(), b.stem()).then(a.cmp(b)));
            folder
                .drawings
                .sort_by(|a, b| natural(a.stem(), b.stem()).then(a.cmp(b)));
        }
        Ok(())
    }

    pub fn nearest_folder(&self, path: &SourcePath) -> SourcePath {
        let mut parent = path.parent();
        while let Some(path) = parent {
            if self.folders.contains_key(&path) {
                return path;
            }
            parent = path.parent();
        }
        SourcePath::root()
    }

    pub fn links(&self) -> Links<'_> {
        let mut index = Links::new(self.attachment_folder.as_deref());
        for (path, note) in &self.notes {
            index.insert(path, Kind::Note);
            if let Some(aliases) = note.field("aliases") {
                for alias in aliases
                    .items()
                    .iter()
                    .filter_map(frontmatter::Value::string)
                {
                    index.alias(alias, path);
                }
            }
        }
        for path in self.files.keys() {
            index.insert(path, Kind::File);
        }
        for path in self.drawings.keys() {
            index.insert(path, Kind::Drawing);
        }
        index
    }
}

/// A sibling folder note belongs to that folder's selection as well as its Page body.
fn skipped_leads<'a>(
    source: &'a dyn SourceTree,
    skipped: &BTreeSet<SourcePath>,
) -> BTreeSet<&'a SourcePath> {
    if skipped.is_empty() {
        return BTreeSet::new();
    }
    let no_skips = BTreeSet::new();
    let mut names = BTreeMap::new();
    for entry in source.entries() {
        let path = &entry.path;
        if entry.kind == EntryKind::File
            && entry.size <= MAX_NOTE_BYTES
            && matches!(path.extension().as_deref(), Some("md" | "markdown"))
            && !path
                .as_str()
                .to_ascii_lowercase()
                .ends_with(".excalidraw.md")
            && !excluded(path, &no_skips)
        {
            names
                .entry((path.parent().unwrap_or_default(), folded(path.stem())))
                .or_insert(path);
        }
    }
    skipped
        .iter()
        .filter_map(|folder| {
            let parent = folder.parent()?;
            let name = folded(folder.file_name());
            if parent.is_root() && name == folded(source.name())
                || names.contains_key(&(folder.clone(), name.clone()))
            {
                return None;
            }
            names.get(&(parent, name)).copied()
        })
        .collect()
}

fn excluded(path: &SourcePath, skipped: &BTreeSet<SourcePath>) -> bool {
    if path.file_name() == ".DS_Store"
        || path
            .as_str()
            .rsplit_once('/')
            .is_some_and(|(directory, _)| {
                directory
                    .split('/')
                    .any(|part| part.starts_with('.') || part == "node_modules")
            })
    {
        return true;
    }
    path.parent().is_some_and(|mut parent| {
        loop {
            if skipped.contains(&parent) {
                break true;
            }
            let Some(next) = parent.parent() else {
                break false;
            };
            parent = next;
        }
    })
}

pub(super) fn too_many_pages() -> ImportError {
    ImportError::too_large(format!(
        "The import would create more than {MAX_IMPORT_PAGES} Pages"
    ))
}

pub(super) fn read_text(source: &dyn SourceTree, path: &SourcePath) -> Result<String, String> {
    let stream = source.open(path).map_err(|error| error.to_string())?;
    let mut bytes = Vec::new();
    stream
        .take(MAX_NOTE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_NOTE_BYTES {
        return Err("The source grew beyond the note size limit".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "The source is not UTF-8".to_owned())?;
    Ok(text
        .strip_prefix('\u{feff}')
        .unwrap_or(&text)
        .replace("\r\n", "\n")
        .replace('\r', "\n"))
}

pub(super) fn natural(left: &str, right: &str) -> Ordering {
    let left = folded(left);
    let right = folded(right);
    let mut a = left.as_str();
    let mut b = right.as_str();
    while let (Some(x), Some(y)) = (a.chars().next(), b.chars().next()) {
        if x.is_ascii_digit() && y.is_ascii_digit() {
            let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
            let (p, q) = (digits(a), digits(b));
            let (n, m) = (
                a[..p].trim_start_matches('0'),
                b[..q].trim_start_matches('0'),
            );
            let order = n.len().cmp(&m.len()).then(n.cmp(m));
            if order != Ordering::Equal {
                return order;
            }
            a = &a[p..];
            b = &b[q..];
            continue;
        }
        let order = x.cmp(&y);
        if order != Ordering::Equal {
            return order;
        }
        a = &a[x.len_utf8()..];
        b = &b[y.len_utf8()..];
    }
    a.len().cmp(&b.len()).then(left.cmp(&right))
}

fn mime(extension: &str) -> Option<&'static str> {
    Some(match extension {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "tif" | "tiff" => "image/tiff",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        _ => return None,
    })
}
