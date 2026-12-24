use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat};
use nodex_markdown::links::encode_component;

use crate::{
    DatabaseSuggestion, IdRole, NoticeCode, PlanOption, PlanProperty, PlanPropertySchema,
    PlanPropertySchemaKind, PlanPropertyValue, PlanValue, PlanWorkflow, SuggestedProperty,
    WorkflowStage, build::Build,
};

use super::export::{Choice, Export, Field, Kind, Node};

pub(super) struct Column {
    pub name: String,
    pub kind: Kind,
    pub property: Option<PlanProperty>,
    pub relation: Option<String>,
    pub stages: BTreeMap<String, (WorkflowStage, bool)>,
}

pub(super) struct Schema {
    pub columns: Vec<Column>,
    pub workflow: Option<PlanWorkflow>,
}

impl Schema {
    pub fn new(
        export: &Export,
        rows: &[String],
        available: &BTreeSet<String>,
        sources: &BTreeMap<String, String>,
        database: &Node,
        build: &mut Build<'_>,
    ) -> Self {
        let mut fields: Vec<(String, Vec<(&Node, &Field)>)> = Vec::new();
        let mut positions = BTreeMap::new();
        for row in rows.iter().map(|id| &export.nodes[id]) {
            for field in &row.fields {
                let index = *positions.entry(field.name.as_str()).or_insert_with(|| {
                    fields.push((field.name.clone(), Vec::new()));
                    fields.len() - 1
                });
                fields[index].1.push((row, field));
            }
        }
        let mut workflow = None;
        let mut columns = Vec::new();
        for (name, samples) in fields {
            let kind = infer(&name, &samples);
            // One built-in Status per Data Source. A second workflow-like column keeps its labels.
            let kind = if kind == Kind::Status && workflow.is_some() {
                Kind::Select
            } else {
                kind
            };
            let key = format!("{}#property/{}", database.key, encode_component(&name));
            let mut column = Column {
                name: name.clone(),
                kind,
                property: None,
                relation: None,
                stages: BTreeMap::new(),
            };
            let schema = match kind {
                Kind::Files | Kind::Title => None,
                Kind::Status => {
                    let mut names = BTreeMap::new();
                    for choice in options(&samples, false) {
                        let recognized = stage(&choice.title)
                            .or_else(|| choice.group.as_deref().and_then(stage));
                        let stage = recognized.unwrap_or(WorkflowStage::Plan);
                        let name = names.entry(stage).or_insert_with(|| choice.title.clone());
                        column.stages.insert(
                            choice.title.clone(),
                            (stage, recognized.is_some() && name == &choice.title),
                        );
                    }
                    workflow = Some(PlanWorkflow { names });
                    None
                }
                Kind::Relation => {
                    let mut targets = BTreeMap::<String, usize>::new();
                    let mut many = false;
                    for (row, field) in &samples {
                        let refs = relation_targets(export, row, field);
                        many |= refs.len() > 1;
                        for id in refs
                            .into_iter()
                            .flatten()
                            .filter(|id| available.contains(*id))
                        {
                            if let Some(parent) = export.nodes[id]
                                .parent
                                .as_ref()
                                .filter(|parent| sources.contains_key(*parent))
                            {
                                *targets.entry(parent.clone()).or_default() += 1;
                            }
                        }
                    }
                    column.relation = targets
                        .into_iter()
                        .max_by_key(|(_, count)| *count)
                        .map(|(id, _)| id);
                    column
                        .relation
                        .as_ref()
                        .map(|target| PlanPropertySchema::Relation {
                            target_data_source_id: sources[target].clone(),
                            many,
                        })
                }
                Kind::Created | Kind::Updated | Kind::Date => Some(PlanPropertySchema::Date),
                Kind::Number => Some(PlanPropertySchema::Number),
                Kind::Checkbox => Some(PlanPropertySchema::Checkbox),
                Kind::Select => Some(PlanPropertySchema::Select),
                Kind::MultiSelect => Some(PlanPropertySchema::MultiSelect),
                Kind::Computed if all(&samples, |text| number(text).is_some()) => {
                    Some(PlanPropertySchema::Number)
                }
                _ => Some(PlanPropertySchema::Text),
            };
            if let Some(schema) = schema {
                let options = if matches!(kind, Kind::Select | Kind::MultiSelect) {
                    options(&samples, kind == Kind::MultiSelect)
                        .into_iter()
                        .map(|option| PlanOption {
                            id: build.id(
                                IdRole::Option,
                                &format!("{key}/{}", encode_component(&option.title)),
                            ),
                            name: option.title,
                            color: option.color,
                        })
                        .collect()
                } else {
                    Vec::new()
                };
                column.property = Some(PlanProperty {
                    id: build.id(IdRole::Property, &key),
                    name,
                    schema,
                    options,
                });
            }
            columns.push(column);
        }
        Self { columns, workflow }
    }

    pub fn suggestion(&self, is_root: bool) -> DatabaseSuggestion {
        let properties = self
            .columns
            .iter()
            .filter_map(|column| {
                let kind = if column.kind == Kind::Status {
                    PlanPropertySchemaKind::Status
                } else if column.kind == Kind::Relation {
                    PlanPropertySchemaKind::Relation
                } else {
                    column.property.as_ref()?.schema.kind()
                };
                Some(SuggestedProperty {
                    name: column.name.clone(),
                    kind,
                })
            })
            .collect();
        DatabaseSuggestion {
            keeps_folder_page: is_root,
            tracks_work: self.workflow.is_some(),
            properties,
        }
    }
}

fn all(samples: &[(&Node, &Field)], test: impl Fn(&str) -> bool) -> bool {
    let mut relevant = samples
        .iter()
        .map(|(_, f)| f.text.trim())
        .filter(|text| !text.is_empty())
        .peekable();
    relevant.peek().is_some() && relevant.all(test)
}

fn infer(name: &str, samples: &[(&Node, &Field)]) -> Kind {
    if let Some(kind) = samples.iter().find_map(|(_, field)| field.kind) {
        return kind;
    }
    if name.eq_ignore_ascii_case("status") && all(samples, |text| stage(text).is_some()) {
        return Kind::Status;
    }
    if let Some(kind) = named_kind(name) {
        return kind;
    }
    if all(samples, |text| {
        matches!(
            text.to_ascii_lowercase().as_str(),
            "yes" | "no" | "true" | "false" | "checked" | "unchecked"
        )
    }) {
        return Kind::Checkbox;
    }
    if all(samples, |text| number(text).is_some()) {
        return Kind::Number;
    }
    if all(samples, |text| date(text).is_some()) {
        return Kind::Date;
    }
    Kind::Text
}

pub(super) fn named_kind(name: &str) -> Option<Kind> {
    Some(match name.to_ascii_lowercase().as_str() {
        "created" | "created time" | "created at" => Kind::Created,
        "updated" | "updated at" | "last edited time" | "last edited" => Kind::Updated,
        "attachments" | "files" | "files & media" => Kind::Files,
        "url" | "email" | "phone" | "people" | "created by" | "last edited by" => Kind::Converted,
        "relation" | "relations" => Kind::Relation,
        "formula" | "rollup" => Kind::Computed,
        _ => return None,
    })
}

fn options(samples: &[(&Node, &Field)], many: bool) -> Vec<Choice> {
    let mut choices = Vec::<Choice>::new();
    let mut indexes = BTreeMap::new();
    for (_, field) in samples {
        let options = if field.choices.is_empty() {
            option_names(field, many)
                .into_iter()
                .map(|title| Choice {
                    title: title.to_owned(),
                    color: None,
                    group: None,
                })
                .collect()
        } else {
            field.choices.clone()
        };
        for option in options {
            let index = *indexes.entry(option.title.clone()).or_insert(choices.len());
            if let Some(existing) = choices.get_mut(index) {
                existing.color = existing.color.take().or(option.color);
                existing.group = existing.group.take().or(option.group);
            } else {
                choices.push(option);
            }
        }
    }
    choices
}

pub(super) fn option_names(field: &Field, many: bool) -> Vec<&str> {
    if !field.choices.is_empty() {
        return field
            .choices
            .iter()
            .map(|choice| choice.title.as_str())
            .collect();
    }
    if many {
        return field
            .text
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .collect();
    }
    let text = field.text.trim();
    (!text.is_empty()).then_some(text).into_iter().collect()
}

fn stage(value: &str) -> Option<WorkflowStage> {
    Some(
        match value
            .trim()
            .to_lowercase()
            .replace(['-', '_'], " ")
            .as_str()
        {
            "inbox" | "triage" | "new" => WorkflowStage::Triage,
            "to do" | "todo" | "not started" | "backlog" | "planned" | "next" | "plan"
            | "ready" => WorkflowStage::Plan,
            "doing" | "in progress" | "active" | "reading" | "started" | "wip" => {
                WorkflowStage::Doing
            }
            "review" | "in review" | "waiting" | "in testing" => WorkflowStage::Review,
            "done" | "complete" | "completed" | "finished" | "read" => WorkflowStage::Done,
            "canceled" | "cancelled" | "dropped" | "abandoned" | "archived" => {
                WorkflowStage::Canceled
            }
            _ => return None,
        },
    )
}

pub(super) fn number(value: &str) -> Option<f64> {
    let value = value.trim();
    let value = value.strip_prefix(['$', '€', '£', '¥']).unwrap_or(value);
    let scaled = value.ends_with('%');
    let value = value
        .trim_end_matches('%')
        .replace(',', "")
        .parse::<f64>()
        .ok()?;
    value
        .is_finite()
        .then(|| if scaled { value / 100.0 } else { value })
}

/// A day, an instant, or a time written without its zone.
enum Moment {
    Day(NaiveDate),
    Clock(NaiveDateTime),
    Instant(String),
}

fn moment(value: &str) -> Option<Moment> {
    let value = value.trim();
    if let Ok(date) = DateTime::parse_from_rfc3339(value) {
        return Some(Moment::Instant(
            date.to_rfc3339_opts(SecondsFormat::AutoSi, true),
        ));
    }
    for format in [
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%B %d, %Y %I:%M %p",
        "%B %d, %Y %H:%M",
    ] {
        if let Ok(date) = NaiveDateTime::parse_from_str(value, format) {
            return Some(Moment::Clock(date));
        }
    }
    ["%Y-%m-%d", "%B %d, %Y", "%b %d, %Y"]
        .iter()
        .find_map(|format| NaiveDate::parse_from_str(value, format).ok())
        .map(Moment::Day)
}

/// A Date Property value. A time without its zone keeps meaning the reader's own clock.
pub(super) fn date(value: &str) -> Option<String> {
    let clock = |at: NaiveDateTime| at.format("%Y-%m-%dT%H:%M").to_string();
    let (start, end) = match value.split_once('→') {
        Some((start, end)) => (start, Some(end.trim())),
        None => (value, None),
    };
    let start = moment(start)?;
    let Some(end) = end else {
        return Some(match start {
            Moment::Day(day) => day.to_string(),
            Moment::Clock(at) => clock(at),
            Moment::Instant(at) => at,
        });
    };
    // An end on the same day is written as its time alone.
    let time = ["%I:%M %p", "%H:%M"]
        .iter()
        .find_map(|format| NaiveTime::parse_from_str(end, format).ok());
    match (start, moment(end), time) {
        (Moment::Day(start), Some(Moment::Day(end)), _) if end >= start => {
            Some(format!("{start}/{end}"))
        }
        (Moment::Clock(start), Some(Moment::Clock(end)), _) if end > start => {
            Some(format!("{}/{}", clock(start), clock(end)))
        }
        (Moment::Clock(start), None, Some(time)) if time > start.time() => Some(format!(
            "{}/{}",
            clock(start),
            clock(start.date().and_time(time))
        )),
        (Moment::Instant(start), Some(Moment::Instant(end)), _) => Some(format!("{start}/{end}")),
        _ => None,
    }
}

/// When something happened, as an instant. A time without its zone counts as UTC.
pub(super) fn instant(value: &str) -> Option<String> {
    let at = match moment(value)? {
        Moment::Day(day) => day.and_time(NaiveTime::MIN),
        Moment::Clock(at) => at,
        Moment::Instant(at) => return Some(at),
    };
    Some(at.and_utc().to_rfc3339_opts(SecondsFormat::Secs, true))
}

pub(super) fn relation_targets<'a>(
    export: &'a Export,
    row: &Node,
    field: &Field,
) -> Vec<Option<&'a str>> {
    if !field.links.is_empty() {
        return field
            .links
            .iter()
            .map(|(href, _)| export.target(&row.path, href))
            .collect();
    }
    if let Some(target) = export.target_by_title(field.text.trim()) {
        return vec![Some(target)];
    }
    field
        .text
        .split(',')
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(|title| export.target_by_title(title))
        .collect()
}

impl Column {
    pub fn value(
        &self,
        field: &Field,
        build: &mut Build<'_>,
        node: &Node,
        page: &str,
    ) -> Option<PlanValue> {
        if self.kind == Kind::Status {
            let label = option_names(field, false).first().copied()?;
            let (stage, exact) = self
                .stages
                .get(label)
                .copied()
                .unwrap_or((WorkflowStage::Plan, false));
            if !exact {
                build.note(
                    NoticeCode::UnsupportedBlock,
                    &node.path,
                    page,
                    Some(&format!(
                        "{}: {} mapped to a workflow stage",
                        self.name, label
                    )),
                );
            }
            return Some(PlanValue::Status { stage });
        }
        let property = self.property.as_ref()?;
        if field.text.trim().is_empty() && field.choices.is_empty() {
            return None;
        }
        if self.kind == Kind::Converted {
            build.note(
                NoticeCode::PropertyBecameText,
                &node.path,
                page,
                Some(&self.name),
            );
        } else if self.kind == Kind::Computed {
            build.note(
                NoticeCode::ComputedValueCopied,
                &node.path,
                page,
                Some(&self.name),
            );
        }
        let raw = field.text.trim();
        let value = match &property.schema {
            PlanPropertySchema::Text => Some(PlanPropertyValue::Text {
                value: raw.to_owned(),
            }),
            PlanPropertySchema::Number => {
                number(raw).map(|value| PlanPropertyValue::Number { value })
            }
            PlanPropertySchema::Checkbox => match raw.to_lowercase().as_str() {
                "yes" | "true" | "checked" | "1" | "☑" | "✓" => {
                    Some(PlanPropertyValue::Checkbox { value: true })
                }
                "no" | "false" | "unchecked" | "0" | "☐" => {
                    Some(PlanPropertyValue::Checkbox { value: false })
                }
                _ => None,
            },
            PlanPropertySchema::Date => date(raw).map(|value| PlanPropertyValue::Date { value }),
            PlanPropertySchema::Select => option_names(field, false)
                .first()
                .and_then(|name| property.options.iter().find(|option| option.name == *name))
                .map(|option| PlanPropertyValue::Select {
                    option_id: option.id.clone(),
                }),
            PlanPropertySchema::MultiSelect => {
                let names = option_names(field, true);
                Some(PlanPropertyValue::MultiSelect {
                    option_ids: property
                        .options
                        .iter()
                        .filter(|option| names.contains(&option.name.as_str()))
                        .map(|option| option.id.clone())
                        .collect(),
                })
            }
            PlanPropertySchema::Relation { .. } => return None,
        };
        if value.is_none() {
            build.note(
                NoticeCode::UnreadableFile,
                &node.path,
                page,
                Some(&self.name),
            );
        }
        value.map(|value| PlanValue::Property {
            property_id: property.id.clone(),
            value,
        })
    }
}
