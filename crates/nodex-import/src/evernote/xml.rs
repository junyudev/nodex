use std::io::{BufReader, Read};

use base64::{Engine, engine::general_purpose::STANDARD};
use md5::{Digest, Md5};
use quick_xml::{Reader, events::Event};

use crate::{ImportError, MAX_IMPORT_FILE_BYTES, MAX_NOTE_BYTES, SourcePath, SourceTree};

const ENCODED_LIMIT: usize = (MAX_IMPORT_FILE_BYTES as usize).div_ceil(3) * 4;
// Bound the parser's own single-event buffer even if a damaged file lacks a closing tag.
const EVENT_LIMIT: u64 = 128 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Note {
    pub title: String,
    pub content: String,
    pub created: String,
    pub updated: String,
    pub guid: String,
    pub source_url: String,
    pub author: String,
    pub tags: Vec<String>,
    pub files: Vec<Resource>,
    pub too_large: bool,
    pub bad_resources: usize,
    pub large_resources: usize,
}

pub(super) struct Resource {
    pub hash: String,
    pub path: SourcePath,
    pub mime: String,
}

#[derive(Default)]
struct Encoded {
    data: Vec<u8>,
    mime: String,
    name: String,
    too_large: bool,
}

impl Encoded {
    fn decode(self, notebook: &SourcePath) -> Result<(Resource, Vec<u8>), bool> {
        if self.too_large {
            return Err(true);
        }
        let bytes = STANDARD.decode(&self.data).map_err(|_| false)?;
        if bytes.len() as u64 > MAX_IMPORT_FILE_BYTES {
            return Err(true);
        }
        let hash = hex::encode(Md5::digest(&bytes));
        let name = self
            .name
            .trim()
            .rsplit(['/', '\\'])
            .next()
            .filter(|name| {
                !name.is_empty() && !matches!(*name, "." | "..") && !name.contains([':', '\0'])
            })
            .map(str::to_owned)
            .unwrap_or_else(|| {
                let ext = self.mime.split_once('/').map(|(_, ext)| ext);
                match ext {
                    Some("jpeg") => format!("{hash}.jpg"),
                    Some(ext) if ext.bytes().all(|byte| byte.is_ascii_alphanumeric()) => {
                        format!("{hash}.{ext}")
                    }
                    _ => hash.clone(),
                }
            });
        let path = SourcePath::new(&format!("{notebook}.resources/{hash}/{name}")).ok_or(false)?;
        Ok((
            Resource {
                hash,
                path,
                mime: self.mime.trim().to_owned(),
            },
            bytes,
        ))
    }

    fn extend(&mut self, text: &str) {
        if self.too_large {
            return;
        }
        self.data.extend(
            text.bytes()
                .filter(|byte| !byte.is_ascii_whitespace())
                .take(ENCODED_LIMIT + 1 - self.data.len()),
        );
        self.too_large = self.data.len() > ENCODED_LIMIT;
    }
}

// Each pass retains one note at a time. Resource bytes are handed to the caller as soon
// as their <resource> closes, so opening a notebook never retains its whole payload.
pub(super) fn visit(
    source: &dyn SourceTree,
    notebook: &SourcePath,
    mut file: impl FnMut(&Resource, &[u8]) -> Result<(), ImportError>,
    mut note: impl FnMut(Note) -> Result<(), ImportError>,
) -> Result<(), ImportError> {
    let input = source.open(notebook)?;
    let mut xml = Reader::from_reader(BufReader::new(input).take(EVENT_LIMIT));
    let mut event = Vec::new();
    let mut stack = Vec::new();
    let mut current = Note::default();
    let mut resource = Encoded::default();
    let mut tag = String::new();
    let mut root_seen = false;
    let mut root_closed = false;
    loop {
        xml.get_mut().set_limit(EVENT_LIMIT);
        let item = xml
            .read_event_into(&mut event)
            .map_err(|error| invalid(notebook, error))?;
        match item {
            Event::Start(start) => {
                let name = start.local_name().as_ref().as_bytes().to_vec();
                if stack.is_empty() {
                    if root_seen || name != b"en-export" {
                        return Err(invalid(notebook, "expected an en-export document"));
                    }
                    root_seen = true;
                }
                if stack.len() == 64 {
                    return Err(invalid(notebook, "XML nesting limit"));
                }
                stack.push(name);
            }
            Event::End(_) => {
                match stack
                    .iter()
                    .map(Vec::as_slice)
                    .collect::<Vec<_>>()
                    .as_slice()
                {
                    [b"en-export", b"note"] => note(std::mem::take(&mut current))?,
                    [b"en-export", b"note", b"tag"] => {
                        let value = std::mem::take(&mut tag);
                        if !value.trim().is_empty() {
                            current.tags.push(value.trim().to_owned());
                        }
                    }
                    [b"en-export", b"note", b"resource"] => {
                        match std::mem::take(&mut resource).decode(notebook) {
                            Ok((entry, bytes)) => {
                                file(&entry, &bytes)?;
                                current.files.push(entry);
                            }
                            Err(true) => current.large_resources += 1,
                            Err(false) => current.bad_resources += 1,
                        }
                    }
                    [b"en-export"] => root_closed = true,
                    _ => {}
                }
                stack.pop();
            }
            Event::Text(text) => {
                value(&stack, &mut current, &mut resource, &mut tag, text.as_ref());
            }
            Event::CData(text) => {
                value(&stack, &mut current, &mut resource, &mut tag, text.as_ref());
            }
            Event::GeneralRef(reference) => {
                let decoded = reference
                    .resolve_char_ref()
                    .map_err(|error| invalid(notebook, error))?;
                if let Some(ch) = decoded {
                    value(
                        &stack,
                        &mut current,
                        &mut resource,
                        &mut tag,
                        ch.encode_utf8(&mut [0; 4]),
                    );
                } else {
                    let name = reference.as_ref();
                    let text = quick_xml::escape::resolve_predefined_entity(name)
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("&{name};"));
                    value(&stack, &mut current, &mut resource, &mut tag, &text);
                }
            }
            Event::Eof if root_closed => return Ok(()),
            Event::Eof => return Err(invalid(notebook, "incomplete XML document")),
            _ => {}
        }
        event.clear();
    }
}

fn value(stack: &[Vec<u8>], note: &mut Note, resource: &mut Encoded, tag: &mut String, text: &str) {
    if stack.first().map(Vec::as_slice) != Some(b"en-export")
        || stack.get(1).map(Vec::as_slice) != Some(b"note")
    {
        return;
    }
    let dest = match stack[2..]
        .iter()
        .map(Vec::as_slice)
        .collect::<Vec<_>>()
        .as_slice()
    {
        [b"title"] => &mut note.title,
        [b"content"] => {
            if note.too_large
                || note.content.len().saturating_add(text.len()) > MAX_NOTE_BYTES as usize
            {
                note.too_large = true;
                note.content.clear();
                return;
            }
            &mut note.content
        }
        [b"created"] => &mut note.created,
        [b"updated"] => &mut note.updated,
        [b"guid"] => &mut note.guid,
        [b"tag"] => tag,
        [b"note-attributes", b"source-url"] => &mut note.source_url,
        [b"note-attributes", b"author"] => &mut note.author,
        [b"resource", b"mime"] => &mut resource.mime,
        [b"resource", b"resource-attributes", b"file-name"] => &mut resource.name,
        [b"resource", b"data"] => return resource.extend(text),
        _ => return,
    };
    if dest.len().saturating_add(text.len()) <= MAX_NOTE_BYTES as usize {
        dest.push_str(text);
    }
}

fn invalid(path: &SourcePath, error: impl std::fmt::Display) -> ImportError {
    ImportError::unreadable(format!("Could not read {path}: {error}"))
}

/// HTML treats a self-closing custom tag as an opening tag. Close ENML void elements
/// explicitly before handing its XHTML to the tolerant HTML parser.
pub(super) fn html_fragment(content: &str) -> String {
    let mut reader = Reader::from_str(content);
    let mut html = String::new();
    let mut start = 0;
    let mut buffer = Vec::new();
    while let Ok(event) = reader.read_event_into(&mut buffer) {
        let end = reader.buffer_position() as usize;
        match event {
            Event::Decl(_) | Event::DocType(_) => {
                start = end;
            }
            Event::Empty(element)
                if matches!(
                    element.local_name().as_ref(),
                    "en-todo" | "en-media" | "en-crypt"
                ) =>
            {
                let Some(markup) = content
                    .get(start..end)
                    .and_then(|markup| markup.strip_suffix("/>"))
                else {
                    break;
                };
                html.push_str(markup);
                html.push_str("></");
                html.push_str(element.local_name().as_ref());
                html.push('>');
                start = end;
            }
            Event::Eof => break,
            _ => {}
        }
        buffer.clear();
    }
    html.push_str(&content[start..]);
    html
}
