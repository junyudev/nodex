use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

use base64::prelude::{BASE64_STANDARD, Engine as _};
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    ImportError, MAX_IMPORT_FILE_BYTES, MAX_NOTE_BYTES, PlanFile, SourcePath, SourceTree,
    markdown::dialect::Wiki,
};

use super::lz_string;

pub(super) struct Drawing {
    pub elements: Vec<Value>,
    pub assets: BTreeMap<String, Asset>,
    pub approximations: Vec<String>,
    pub embedded: BTreeMap<String, EmbeddedImage>,
}

pub(super) struct Asset {
    pub path: String,
    pub fragment: Option<String>,
}

pub(super) struct EmbeddedImage {
    pub size: u64,
    pub mime: String,
    pub extension: &'static str,
}

const EMBEDDED_PREFIX: &str = ".nodex-import-excalidraw-images/";

static DRAWING_FENCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^ {0,3}(`{3,}|~{3,})(compressed-json|json)[ \t]*$")
        .expect("fixed fence pattern")
});

pub(super) fn title(path: &SourcePath) -> &str {
    let stem = path.stem();
    stem.get(..stem.len().saturating_sub(".excalidraw".len()))
        .filter(|prefix| stem[prefix.len()..].eq_ignore_ascii_case(".excalidraw"))
        .unwrap_or(stem)
}

pub(super) fn read(path: &SourcePath, source: &str) -> Result<Drawing, String> {
    let drawing = if path.extension().as_deref() == Some("canvas") {
        json_canvas(source)?
    } else {
        excalidraw(source)?
    };
    if drawing.elements.len() > 100_000 || drawing.assets.len() + drawing.embedded.len() > 10_000 {
        return Err("Drawing exceeds Canvas element or image limits".into());
    }
    Ok(drawing)
}

fn excalidraw_scene(source: &str) -> Result<Value, String> {
    let fence = DRAWING_FENCE
        .captures_iter(source)
        .last()
        .ok_or("Drawing block is missing")?;
    let opening = fence.get(0).ok_or("Drawing block is missing")?;
    let literal = source[opening.end()..]
        .strip_prefix('\n')
        .ok_or("Drawing block is empty")?;
    let end = literal
        .lines()
        .find(|line| {
            let line = line.trim();
            line.starts_with(&fence[1]) && line.bytes().all(|byte| byte == fence[1].as_bytes()[0])
        })
        .ok_or("Drawing block has no closing fence")?;
    let end = literal
        .lines()
        .take_while(|line| *line != end)
        .map(|line| line.len() + 1)
        .sum::<usize>();
    let literal = &literal[..end];
    let json = if &fence[2] == "compressed-json" {
        let units = lz_string::decompress(literal, MAX_NOTE_BYTES as usize)
            .ok_or("Compressed drawing is invalid or exceeds the note size limit")?;
        String::from_utf16(&units).map_err(|_| "Compressed drawing is not valid UTF-16")?
    } else {
        literal.into()
    };
    if json.len() as u64 > MAX_NOTE_BYTES {
        return Err("Drawing exceeds the note size limit".into());
    }
    serde_json::from_str(&json).map_err(|error| error.to_string())
}

fn excalidraw(source: &str) -> Result<Drawing, String> {
    let mut scene = excalidraw_scene(source)?;
    let elements = scene
        .get_mut("elements")
        .and_then(Value::as_array_mut)
        .map(std::mem::take)
        .ok_or("Drawing has no element list")?;
    let mut ids = BTreeSet::new();
    if elements.iter().any(|element| {
        element["id"]
            .as_str()
            .is_none_or(|id| id.is_empty() || id.len() > 512 || !ids.insert(id))
            || element["type"].as_str().is_none()
            || element["version"].as_u64().is_none_or(|v| v == 0)
            || element["versionNonce"].as_u64().is_none()
            || element["isDeleted"].as_bool().is_none()
    }) {
        return Err("Drawing has invalid or duplicate element identities".into());
    }
    let assets = source
        .lines()
        .skip_while(|line| line.trim_end() != "## Embedded Files")
        .skip(1)
        .take_while(|line| !line.starts_with("## "))
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            let link = Wiki::parse(value.trim())?;
            let (path, fragment) = link
                .target
                .split_once('#')
                .map_or((link.target.as_str(), None), |(path, fragment)| {
                    (path, Some(fragment.to_owned()))
                });
            Some((
                key.trim().to_owned(),
                Asset {
                    path: path.into(),
                    fragment,
                },
            ))
        })
        .collect();
    let slots = elements
        .iter()
        .filter(|element| element["type"] == "image")
        .filter_map(|element| element["fileId"].as_str())
        .collect::<BTreeSet<_>>();
    let embedded = slots
        .into_iter()
        .filter_map(|slot| {
            let (mime, extension, bytes) = embedded_image(&scene, slot)?;
            Some((
                slot.into(),
                EmbeddedImage {
                    mime: mime.into(),
                    extension,
                    size: bytes.len() as u64,
                },
            ))
        })
        .collect();
    Ok(Drawing {
        elements,
        assets,
        embedded,
        approximations: Vec::new(),
    })
}

fn embedded_image<'a>(scene: &'a Value, slot: &str) -> Option<(&'a str, &'static str, Vec<u8>)> {
    let (mime_header, encoded) = scene
        .get("files")?
        .get(slot)?
        .get("dataURL")?
        .as_str()?
        .strip_prefix("data:")?
        .split_once(',')?;
    let mime = mime_header.strip_suffix(";base64")?;
    let extension = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "image/bmp" => "bmp",
        "image/avif" => "avif",
        "image/x-icon" => "ico",
        _ => return None,
    };
    let bytes = BASE64_STANDARD.decode(encoded).ok()?;
    (!bytes.is_empty() && bytes.len() as u64 <= MAX_IMPORT_FILE_BYTES)
        .then_some((mime, extension, bytes))
}

pub(super) fn embedded_path(path: &SourcePath, slot: &str) -> Option<SourcePath> {
    SourcePath::new(&format!("{EMBEDDED_PREFIX}{path}/{}", hex::encode(slot)))
}

pub(crate) fn open_embedded_image(
    file: &PlanFile,
    source: &dyn SourceTree,
) -> Result<Option<Vec<u8>>, ImportError> {
    let Some(key) = file.path.as_str().strip_prefix(EMBEDDED_PREFIX) else {
        return Ok(None);
    };
    let invalid = || {
        ImportError::unreadable(format!(
            "Could not read embedded image from {}",
            file.origin.path
        ))
    };
    let (drawing, encoded_slot) = key.rsplit_once('/').ok_or_else(invalid)?;
    if drawing != file.origin.path.as_str()
        || !drawing.to_ascii_lowercase().ends_with(".excalidraw.md")
    {
        return Err(invalid());
    }
    let slot = String::from_utf8(hex::decode(encoded_slot).map_err(|_| invalid())?)
        .map_err(|_| invalid())?;
    let text =
        super::vault::read_text(source, &file.origin.path).map_err(ImportError::unreadable)?;
    let scene = excalidraw_scene(&text).map_err(ImportError::unreadable)?;
    let (mime, _, bytes) = embedded_image(&scene, &slot).ok_or_else(invalid)?;
    if file.mime.as_deref() != Some(mime) || file.size != bytes.len() as u64 {
        return Err(ImportError::unreadable(format!(
            "Embedded image in {} changed after planning",
            file.origin.path
        )));
    }
    Ok(Some(bytes))
}

#[derive(Deserialize)]
struct Scene {
    #[serde(default)]
    nodes: Vec<Node>,
    #[serde(default)]
    edges: Vec<Edge>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    text: Option<String>,
    file: Option<String>,
    url: Option<String>,
    label: Option<String>,
    subpath: Option<String>,
    background: Option<String>,
    color: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Edge {
    id: String,
    from_node: String,
    to_node: String,
    from_side: Option<String>,
    to_side: Option<String>,
    from_end: Option<String>,
    to_end: Option<String>,
    color: Option<String>,
    label: Option<String>,
}

fn json_canvas(source: &str) -> Result<Drawing, String> {
    let scene: Scene = serde_json::from_str(source).map_err(|error| error.to_string())?;
    let mut elements = Vec::new();
    let mut assets = BTreeMap::new();
    let mut approximations = Vec::new();
    let nodes = scene
        .nodes
        .iter()
        .map(|node| (&node.id, node))
        .collect::<BTreeMap<_, _>>();
    let mut ids = BTreeSet::new();
    if scene
        .nodes
        .iter()
        .map(|node| &node.id)
        .chain(scene.edges.iter().map(|edge| &edge.id))
        .any(|id| id.is_empty() || id.len() > 512 || !ids.insert(id.clone()))
    {
        return Err("Canvas has invalid or duplicate elements".into());
    }
    for node in &scene.nodes {
        let mut element = element(
            &node.id,
            "rectangle",
            node.x,
            node.y,
            node.width.max(1.0),
            node.height.max(1.0),
        );
        if let Some(color) = node.color.as_deref().and_then(canvas_color) {
            element["strokeColor"] = json!(color);
        }
        match node.kind.as_str() {
            "text" => set_text(&mut element, node.text.as_deref().unwrap_or_default()),
            "file" => {
                let file = node.file.as_deref().unwrap_or_default();
                assets.insert(
                    node.id.clone(),
                    Asset {
                        path: file.into(),
                        fragment: node
                            .subpath
                            .as_deref()
                            .and_then(|subpath| subpath.strip_prefix('#'))
                            .filter(|fragment| !fragment.is_empty())
                            .map(str::to_owned),
                    },
                );
                set_text(
                    &mut element,
                    &format!("{file}{}", node.subpath.as_deref().unwrap_or_default()),
                );
            }
            "link" => {
                let url = node.url.as_deref().unwrap_or_default();
                set_text(&mut element, url);
                if url.starts_with("https://") || url.starts_with("http://") {
                    element["link"] = json!(url);
                }
                approximations.push(format!("Link preview: {url}"));
            }
            "group" => {
                if let Some(label) = &node.label {
                    let label_id = free_id(&ids, &format!("{}-label", node.id));
                    ids.insert(label_id.clone());
                    let mut label_element =
                        element_for_label(&label_id, label, node.x, node.y - 24.0, node.width);
                    label_element["strokeColor"] = element["strokeColor"].clone();
                    elements.push(label_element);
                }
                if let Some(background) = &node.background {
                    approximations.push(format!("Group background: {background}"));
                }
            }
            unknown => {
                set_text(&mut element, unknown);
                approximations.push(format!("Canvas node type: {unknown}"));
            }
        }
        elements.push(element);
    }
    for edge in &scene.edges {
        let (Some(from), Some(to)) = (nodes.get(&edge.from_node), nodes.get(&edge.to_node)) else {
            approximations.push(format!("Edge with missing node: {}", edge.id));
            continue;
        };
        let (x, y) = port(from, edge.from_side.as_deref());
        let (end_x, end_y) = port(to, edge.to_side.as_deref());
        let (dx, dy) = (end_x - x, end_y - y);
        let mut arrow = element(&edge.id, "arrow", x, y, dx.abs(), dy.abs());
        arrow["points"] = json!([[0, 0], [dx, dy]]);
        arrow["startArrowhead"] =
            json!((edge.from_end.as_deref() == Some("arrow")).then_some("arrow"));
        arrow["endArrowhead"] = json!((edge.to_end.as_deref() == Some("arrow")).then_some("arrow"));
        arrow["startBinding"] = Value::Null;
        arrow["endBinding"] = Value::Null;
        arrow["elbowed"] = json!(false);
        if let Some(color) = edge.color.as_deref().and_then(canvas_color) {
            arrow["strokeColor"] = json!(color);
        }
        elements.push(arrow);
        if let Some(label) = &edge.label {
            let id = free_id(&ids, &format!("{}-label", edge.id));
            ids.insert(id.clone());
            elements.push(element_for_label(
                &id,
                label,
                x + dx / 2.0,
                y + dy / 2.0,
                160.0,
            ));
        }
    }
    Ok(Drawing {
        elements,
        assets,
        embedded: BTreeMap::new(),
        approximations,
    })
}

fn canvas_color(color: &str) -> Option<&str> {
    Some(match color {
        "1" => "#fb464c",
        "2" => "#e9973f",
        "3" => "#e0de71",
        "4" => "#44cf6e",
        "5" => "#53dfdd",
        "6" => "#a882ff",
        hex if hex.len() == 7
            && hex.starts_with('#')
            && hex[1..].bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            hex
        }
        _ => return None,
    })
}

fn port(node: &Node, side: Option<&str>) -> (f64, f64) {
    let (x, y) = match side {
        Some("top") => (0.5, 0.0),
        Some("right") => (1.0, 0.5),
        Some("bottom") => (0.5, 1.0),
        Some("left") => (0.0, 0.5),
        _ => (0.5, 0.5),
    };
    (node.x + node.width * x, node.y + node.height * y)
}

fn free_id(ids: &BTreeSet<String>, base: &str) -> String {
    let mut id = base.to_owned();
    while ids.contains(&id) {
        id.push('-');
    }
    id
}

fn element_for_label(id: &str, text: &str, x: f64, y: f64, width: f64) -> Value {
    let mut value = element(id, "text", x, y, width.max(1.0), 24.0);
    set_text(&mut value, text);
    value
}

fn element(id: &str, kind: &str, x: f64, y: f64, width: f64, height: f64) -> Value {
    json!({
        "id": id, "type": kind, "x": x, "y": y, "width": width, "height": height, "angle": 0,
        "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid",
        "strokeWidth": 1, "strokeStyle": "solid", "roughness": 0, "opacity": 100,
        "groupIds": [], "frameId": null, "roundness": null, "seed": 1, "version": 1, "versionNonce": 1,
        "isDeleted": false, "boundElements": null, "updated": 0, "link": null, "locked": false
    })
}

fn set_text(element: &mut Value, value: &str) {
    element["type"] = json!("text");
    element["text"] = json!(value);
    element["originalText"] = json!(value);
    element["fontSize"] = json!(16);
    element["fontFamily"] = json!(1);
    element["textAlign"] = json!("left");
    element["verticalAlign"] = json!("top");
    element["containerId"] = Value::Null;
    element["lineHeight"] = json!(1.25);
    element["autoResize"] = json!(false);
}

pub(super) fn set_image(element: &mut Value, key: &str) {
    element["type"] = json!("image");
    element["fileId"] = json!(key);
    element["status"] = json!("saved");
    element["scale"] = json!([1, 1]);
    element["crop"] = Value::Null;
}

pub(super) fn missing_image(element: &mut Value, label: &str) {
    set_text(element, label);
    element
        .as_object_mut()
        .map(|element| element.remove("fileId"));
}
