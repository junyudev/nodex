use std::collections::HashMap;

use chrono::{DateTime, NaiveDate, NaiveDateTime};
use yaml_rust2::{
    Yaml, YamlLoader,
    parser::{Event, Parser},
};

use crate::MAX_NOTE_BYTES;

#[derive(Clone, Debug)]
pub(crate) struct Property {
    pub name: String,
    pub key: String,
    pub value: Value,
}

#[derive(Clone, Debug)]
pub(crate) enum Value {
    String(String),
    Number(f64, String),
    Bool(bool),
    List(Vec<Value>),
    Null,
}

impl Value {
    pub fn items(&self) -> &[Self] {
        match self {
            Self::List(items) => items,
            Self::Null => &[],
            value => std::slice::from_ref(value),
        }
    }

    pub fn string(&self) -> Option<&str> {
        match self {
            Self::String(value) => Some(value),
            _ => None,
        }
    }

    pub fn display(&self) -> String {
        match self {
            Self::String(value) | Self::Number(_, value) => value.clone(),
            Self::Bool(value) => value.to_string(),
            Self::List(values) => values
                .iter()
                .map(Self::display)
                .collect::<Vec<_>>()
                .join(", "),
            Self::Null => String::new(),
        }
    }

    fn from_yaml(value: &Yaml) -> Self {
        match value {
            Yaml::String(value) => Self::String(value.clone()),
            Yaml::Integer(value) => Self::Number(*value as f64, value.to_string()),
            Yaml::Real(value) => value
                .parse::<f64>()
                .ok()
                .filter(|number| number.is_finite())
                .map_or_else(
                    || Self::String(value.clone()),
                    |number| Self::Number(number, value.clone()),
                ),
            Yaml::Boolean(value) => Self::Bool(*value),
            Yaml::Null | Yaml::BadValue => Self::Null,
            Yaml::Array(values) => {
                // Obsidian also accepts unquoted [[Note]] in a YAML scalar position.
                if let [Yaml::Array(inner)] = values.as_slice()
                    && let [Yaml::String(target)] = inner.as_slice()
                {
                    return Self::String(format!("[[{target}]]"));
                }
                Self::List(values.iter().map(Self::from_yaml).collect())
            }
            Yaml::Hash(entries) => Self::String(
                entries
                    .iter()
                    .map(|(key, value)| {
                        format!(
                            "{}: {}",
                            Self::from_yaml(key).display(),
                            Self::from_yaml(value).display()
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(", "),
            ),
            Yaml::Alias(_) => Self::Null,
        }
    }
}

pub(crate) fn read(source: &str) -> (&str, Result<Vec<Property>, String>) {
    let Some((first, rest)) = source.split_once('\n') else {
        return (source, Ok(Vec::new()));
    };
    if first.trim_end() != "---" {
        return (source, Ok(Vec::new()));
    }
    let mut end = 0;
    for line in rest.split_inclusive('\n') {
        if matches!(line.trim_end(), "---" | "...") {
            return (&rest[end + line.len()..], properties(&rest[..end]));
        }
        end += line.len();
    }
    // An opening thematic break is valid Markdown. A would-be mapping with no
    // closing delimiter stays visible and is reported.
    let result = if rest.lines().next().is_some_and(|line| line.contains(':')) {
        Err("Frontmatter is missing its closing delimiter".into())
    } else {
        Ok(Vec::new())
    };
    (source, result)
}

fn properties(yaml: &str) -> Result<Vec<Property>, String> {
    bound_yaml(yaml)?;
    let documents = YamlLoader::load_from_str(yaml).map_err(|error| error.to_string())?;
    match documents.as_slice() {
        [] | [Yaml::Null] => Ok(Vec::new()),
        [Yaml::Hash(entries)] => entries
            .iter()
            .map(|(name, value)| {
                let name = name.as_str().ok_or("Frontmatter keys must be text")?;
                Ok(Property {
                    name: name.into(),
                    key: name.trim().to_lowercase(),
                    value: Value::from_yaml(value),
                })
            })
            .collect(),
        _ => Err("Frontmatter must be a YAML mapping".into()),
    }
}

/// The YAML loader copies alias targets. Bound the expanded document before those copies.
fn bound_yaml(source: &str) -> Result<(), String> {
    let mut parser = Parser::new_from_str(source);
    let mut frames = vec![(0, 0u64)];
    let mut anchors = HashMap::new();
    loop {
        let (event, _) = parser.next_token().map_err(|error| error.to_string())?;
        let (anchor, size) = match event {
            Event::SequenceStart(anchor, _) | Event::MappingStart(anchor, _) => {
                if frames.len() > 128 {
                    return Err("Frontmatter nesting exceeds 128 levels".into());
                }
                frames.push((anchor, 1));
                continue;
            }
            Event::SequenceEnd | Event::MappingEnd => {
                frames.pop().ok_or("Invalid YAML structure")?
            }
            Event::Scalar(value, _, anchor, _) => (anchor, value.len() as u64 + 1),
            Event::Alias(anchor) => (
                0,
                *anchors
                    .get(&anchor)
                    .ok_or("Frontmatter contains a recursive alias")?,
            ),
            Event::StreamEnd => return Ok(()),
            _ => continue,
        };
        if anchor != 0 {
            anchors.insert(anchor, size);
        }
        let (_, current) = frames.last_mut().ok_or("Invalid YAML structure")?;
        *current += size;
        if *current > MAX_NOTE_BYTES {
            return Err("Expanded frontmatter exceeds the note size limit".into());
        }
    }
}

pub(crate) fn internal(key: &str) -> bool {
    matches!(
        key,
        "cssclasses" | "cssclass" | "publish" | "permalink" | "banner" | "position"
    )
}

pub(crate) fn understood(key: &str) -> bool {
    internal(key)
        || matches!(
            key,
            "aliases" | "tags" | "created" | "updated" | "date created" | "date modified"
        )
}

pub(crate) fn is_date(value: &str) -> bool {
    value.len() == 10
        && value.as_bytes().get(4) == Some(&b'-')
        && value.as_bytes().get(7) == Some(&b'-')
        && value.bytes().filter(|byte| byte.is_ascii_digit()).count() == 8
        && NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
}

pub(crate) fn is_datetime(value: &str) -> bool {
    value.as_bytes().get(10) == Some(&b'T') && DateTime::parse_from_rfc3339(value).is_ok()
}

pub(crate) fn is_local_datetime(value: &str) -> bool {
    value.as_bytes().get(10) == Some(&b'T')
        && ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M"]
            .iter()
            .any(|format| NaiveDateTime::parse_from_str(value, format).is_ok())
}

/// A Date Property value: a day, an instant, or a time that means the reader's own clock.
pub(crate) fn date(value: &str) -> Option<String> {
    if is_date(value) || is_datetime(value) {
        return Some(value.to_owned());
    }
    is_local_datetime(value).then(|| value[..16].to_owned())
}

pub(crate) fn timestamp(value: &str) -> Option<String> {
    if is_date(value) {
        return Some(format!("{value}T00:00:00Z"));
    }
    is_datetime(value).then(|| value.to_owned())
}
