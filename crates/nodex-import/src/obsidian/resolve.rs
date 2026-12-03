use std::collections::HashMap;

use percent_encoding::percent_decode_str;

use crate::SourcePath;
use crate::markdown::dialect::folded;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Kind {
    Note,
    File,
    Drawing,
}

#[derive(Clone, Copy)]
pub(super) struct Target<'a> {
    pub path: &'a SourcePath,
    pub kind: Kind,
}

#[derive(Default)]
pub(super) struct Links<'a> {
    exact: HashMap<String, Target<'a>>,
    suffix: HashMap<String, Target<'a>>,
    aliases: HashMap<String, Target<'a>>,
    attachment_folder: Option<&'a str>,
}

impl<'a> Links<'a> {
    pub fn new(attachment_folder: Option<&'a str>) -> Self {
        Self {
            attachment_folder,
            ..Self::default()
        }
    }

    pub fn insert(&mut self, path: &'a SourcePath, kind: Kind) {
        let target = Target { path, kind };
        self.index(path.as_str(), target);
        if matches!(kind, Kind::Note | Kind::Drawing)
            && matches!(
                path.extension().as_deref(),
                Some("md" | "markdown" | "canvas")
            )
            && let Some((stem, _)) = path.as_str().rsplit_once('.')
        {
            self.index(stem, target);
        }
        if kind == Kind::Drawing
            && let Some(stem) = path.as_str().strip_suffix(".excalidraw.md")
        {
            self.index(stem, target);
        }
    }

    fn index(&mut self, path: &str, target: Target<'a>) {
        let path = folded(path);
        insert_preferred(&mut self.exact, path.clone(), target);
        for (index, _) in path.match_indices('/') {
            insert_preferred(&mut self.suffix, path[index + 1..].into(), target);
        }
    }

    pub fn alias(&mut self, alias: &str, path: &'a SourcePath) {
        insert_preferred(
            &mut self.aliases,
            folded(alias),
            Target {
                path,
                kind: Kind::Note,
            },
        );
    }

    /// JSON Canvas stores a literal path from the vault root.
    pub fn source_path(&self, name: &str) -> Option<Target<'a>> {
        let key = folded(SourcePath::new(name)?.as_str());
        let target = self.exact.get(&key)?;
        (folded(target.path.as_str()) == key).then_some(*target)
    }

    pub fn lookup(&self, from: &'a SourcePath, name: &str, markdown: bool) -> Option<Target<'a>> {
        let decoded = if markdown {
            percent_decode_str(name).decode_utf8().ok()?
        } else {
            name.into()
        };
        let decoded = decoded.replace('\\', "/");
        if decoded.is_empty() {
            return Some(Target {
                path: from,
                kind: Kind::Note,
            });
        }
        let parent = from.parent().unwrap_or_default();
        if !decoded.starts_with('/')
            && let Some(relative) = relative_path(parent.as_str(), &decoded)
            && let Some(target) = self.exact.get(&relative)
        {
            return Some(*target);
        }
        if decoded.split('/').any(|part| part == "..") {
            return None;
        }

        let name = folded(decoded.trim_start_matches('/'));
        if !name.contains('/')
            && let Some(folder) = self.attachment_folder
            && let Some(folder) = relative_path(parent.as_str(), folder)
            && let Some(target) = self.exact.get(&format!("{folder}/{name}"))
            && target.kind == Kind::File
        {
            return Some(*target);
        }
        self.exact
            .get(&name)
            .or_else(|| self.suffix.get(&name))
            .or_else(|| self.aliases.get(&name))
            .copied()
    }
}

fn insert_preferred<'a>(index: &mut HashMap<String, Target<'a>>, key: String, target: Target<'a>) {
    index
        .entry(key)
        .and_modify(|existing| {
            let order = (target.path.as_str().len(), target.path)
                .cmp(&(existing.path.as_str().len(), existing.path));
            if order.is_lt() {
                *existing = target;
            }
        })
        .or_insert(target);
}

fn relative_path(base: &str, path: &str) -> Option<String> {
    let base = if path.starts_with('/') { "" } else { base };
    let mut segments = base
        .split('/')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                segments.pop()?;
            }
            part => segments.push(part),
        }
    }
    Some(folded(&segments.join("/")))
}

pub(super) fn local_url(url: &str) -> bool {
    if url.is_empty() || url.starts_with("//") {
        return false;
    }
    let Some((prefix, _)) = url.split_once(':') else {
        return true;
    };
    prefix.contains(['/', '#', '?'])
}
