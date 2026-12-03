use std::collections::{BTreeMap, BTreeSet};

use super::{
    resolve::{Kind, Links},
    vault::{Folder, Vault},
};
use crate::markdown::{
    dialect::Wiki,
    frontmatter::{self, Value},
};
use crate::{
    DatabaseSuggestion, IdAllocator, IdRole, Origin, PlanDatabase, PlanOption, PlanParent,
    PlanProperty, PlanPropertySchema, PlanPropertySchemaKind as KindOf, PlanPropertyValue,
    PlanRelations, PlanValue, PlanView, PlanViewLayout, PlanWorkflow, SourcePath,
    SuggestedProperty, WorkflowStage,
};

struct Field {
    name: String,
    key: String,
    kind: KindOf,
    many: bool,
    options: BTreeSet<String>,
}

pub(super) struct Schema {
    fields: Vec<Field>,
    workflow: Option<PlanWorkflow>,
}

impl Schema {
    pub fn suggest(
        vault: &Vault,
        folder: &Folder,
        links: &Links<'_>,
    ) -> Option<DatabaseSuggestion> {
        let paths = &folder.notes;
        let count = paths.len();
        if count < 5
            || paths
                .iter()
                .filter(|path| !vault.notes[*path].properties.is_empty())
                .count()
                * 5
                < count * 3
        {
            return None;
        }
        let mut fields = BTreeMap::new();
        for path in paths {
            let unique = vault.notes[path]
                .properties
                .iter()
                .filter(|p| !frontmatter::understood(&p.key))
                .map(|p| &p.key)
                .collect::<BTreeSet<_>>();
            for key in unique {
                *fields.entry(key).or_insert(0) += 1;
            }
        }
        if fields
            .values()
            .filter(|&&present| present * 2 >= count)
            .count()
            < 2
        {
            return None;
        }
        let schema = Self::infer(vault, paths, links);
        Some(DatabaseSuggestion {
            keeps_folder_page: folder.keeps_folder_page(),
            tracks_work: schema.workflow.is_some(),
            properties: schema
                .fields
                .into_iter()
                .map(|field| SuggestedProperty {
                    name: field.name,
                    kind: field.kind,
                })
                .collect(),
        })
    }

    fn infer(vault: &Vault, paths: &[SourcePath], links: &Links<'_>) -> Self {
        let mut entries = Vec::<(&str, &str, Vec<_>)>::new();
        let mut index = BTreeMap::new();
        for path in paths {
            for property in &vault.notes[path].properties {
                if frontmatter::internal(&property.key) || property.value.items().is_empty() {
                    continue;
                }
                let at = *index.entry(property.key.as_str()).or_insert_with(|| {
                    entries.push((&property.name, &property.key, Vec::new()));
                    entries.len() - 1
                });
                entries[at].2.push((path, &property.value));
            }
        }
        let rows = paths.iter().collect::<BTreeSet<_>>();
        let mut workflow = None;
        let mut fields = Vec::new();
        for (name, key, entries) in entries {
            let many = entries
                .iter()
                .any(|(_, value)| matches!(value, Value::List(_)));
            let strings = entries
                .iter()
                .flat_map(|(_, value)| value.items())
                .all(|value| value.string().is_some());
            let names = entries
                .iter()
                .flat_map(|(_, value)| value.items())
                .filter_map(Value::string);
            let mut options = BTreeSet::new();
            let kind = match key {
                "tags" => {
                    options.extend(entries.iter().flat_map(|(_, value)| tag_names(value)));
                    KindOf::Tags
                }
                "status" => {
                    let stages: Option<Vec<_>> = entries
                        .iter()
                        .map(|(_, value)| {
                            let name = value.string()?.trim();
                            Some((stage(name)?, name.to_owned()))
                        })
                        .collect();
                    if let Some(stages) = stages {
                        let mut names = BTreeMap::new();
                        for (stage, name) in stages {
                            names.entry(stage).or_insert(name);
                        }
                        workflow = Some(PlanWorkflow { names });
                        KindOf::Status
                    } else {
                        options.extend(entries.iter().map(|(_, value)| value.display()));
                        KindOf::Select
                    }
                }
                _ if entries
                    .iter()
                    .all(|(_, value)| matches!(value, Value::Bool(_))) =>
                {
                    KindOf::Checkbox
                }
                _ if entries
                    .iter()
                    .all(|(_, value)| matches!(value, Value::Number(..))) =>
                {
                    KindOf::Number
                }
                _ if strings && !many && names.clone().all(frontmatter::is_date) => KindOf::Date,
                _ if strings && !many && names.clone().all(frontmatter::is_datetime) => {
                    KindOf::Datetime
                }
                _ if !many && names.clone().any(frontmatter::is_local_datetime) => KindOf::Text,
                _ if strings && names.clone().all(|name| Wiki::parse(name).is_some()) => {
                    let all_local = entries.iter().all(|(path, value)| {
                        value.items().iter().all(|item| {
                            relation_target(links, path, item)
                                .is_some_and(|target| rows.contains(target))
                        })
                    });
                    if all_local {
                        KindOf::Relation
                    } else {
                        KindOf::Text
                    }
                }
                _ if strings && many => {
                    options.extend(names.map(str::to_owned));
                    KindOf::MultiSelect
                }
                _ if strings => {
                    options.extend(names.map(str::to_owned));
                    if options.len() <= 24 && options.len() < entries.len() {
                        KindOf::Select
                    } else {
                        options.clear();
                        KindOf::Text
                    }
                }
                _ => KindOf::Text,
            };
            let name = match kind {
                KindOf::Tags => "Tags",
                KindOf::Status => "Status",
                _ => name,
            };
            fields.push(Field {
                name: name.into(),
                key: key.into(),
                kind,
                many,
                options,
            });
        }
        Self { fields, workflow }
    }
}

pub(super) struct Database {
    pub plan: PlanDatabase,
    fields: Vec<(Field, String, BTreeMap<String, String>)>,
}

impl Database {
    pub fn new(
        vault: &Vault,
        path: &SourcePath,
        parent: PlanParent,
        links: &Links<'_>,
        ids: &mut dyn IdAllocator,
    ) -> Self {
        let schema = Schema::infer(vault, &vault.folders[path].notes, links);
        let key = path.as_str();
        let data_source_id = ids.id(IdRole::DataSource, key);
        let mut tags = Vec::new();
        let mut properties = Vec::new();
        let mut fields = Vec::new();
        for field in schema.fields {
            let field_key = stable_field_key(path, &field.key);
            let options = field
                .options
                .iter()
                .map(|name| PlanOption {
                    id: ids.id(
                        IdRole::Option,
                        &format!("{field_key}:{}:{name}", name.len()),
                    ),
                    name: name.clone(),
                    color: None,
                })
                .collect::<Vec<_>>();
            let property_id = match field.kind {
                KindOf::Status => "status".into(),
                KindOf::Tags => {
                    tags.clone_from(&options);
                    "tags".into()
                }
                kind => {
                    let id = ids.id(IdRole::Property, &field_key);
                    properties.push(PlanProperty {
                        id: id.clone(),
                        name: field.name.clone(),
                        schema: property_schema(kind, &data_source_id, field.many),
                        options: options.clone(),
                    });
                    id
                }
            };
            let options = options
                .into_iter()
                .map(|option| (option.name, option.id))
                .collect();
            fields.push((field, property_id, options));
        }
        let shown = fields
            .iter()
            .take(4)
            .map(|(_, id, _)| id.clone())
            .collect::<Vec<_>>();
        let mut views = vec![PlanView {
            id: ids.id(IdRole::View, &format!("{key}#list")),
            name: "List".into(),
            layout: PlanViewLayout::List,
            group_by: None,
            shown: shown.clone(),
        }];
        if schema.workflow.is_some() {
            views.push(PlanView {
                id: ids.id(IdRole::View, &format!("{key}#board")),
                name: "Board".into(),
                layout: PlanViewLayout::Board,
                group_by: Some("status".into()),
                shown,
            });
        }
        Self {
            plan: PlanDatabase {
                id: ids.id(IdRole::Database, key),
                data_source_id,
                parent,
                title: path.file_name().into(),
                workflow: schema.workflow,
                tags,
                properties,
                views,
                origin: Origin {
                    path: path.clone(),
                    ..Origin::default()
                },
            },
            fields,
        }
    }

    pub fn values(
        &self,
        vault: &Vault,
        path: &SourcePath,
        links: &Links<'_>,
        pages: &BTreeMap<SourcePath, String>,
        relations: &mut Vec<PlanRelations>,
    ) -> Vec<PlanValue> {
        let mut values = Vec::new();
        for (field, property_id, options) in &self.fields {
            let Some(value) = vault.notes[path]
                .field(&field.key)
                .filter(|value| !value.items().is_empty())
            else {
                continue;
            };
            let option_ids = |names: Vec<String>| {
                let mut seen = BTreeSet::new();
                names
                    .iter()
                    .filter_map(|name| options.get(name))
                    .filter(|id| seen.insert(*id))
                    .cloned()
                    .collect()
            };
            let property = match (field.kind, value) {
                (KindOf::Tags, _) => {
                    values.push(PlanValue::Tags {
                        option_ids: option_ids(tag_names(value)),
                    });
                    continue;
                }
                (KindOf::Status, Value::String(name)) => {
                    if let Some(stage) = stage(name) {
                        values.push(PlanValue::Status { stage });
                    }
                    continue;
                }
                (KindOf::Relation, _) => {
                    let mut seen = BTreeSet::new();
                    let target_page_ids = value
                        .items()
                        .iter()
                        .filter_map(|item| relation_target(links, path, item))
                        .filter_map(|path| pages.get(path))
                        .filter(|id| seen.insert(*id))
                        .cloned()
                        .collect();
                    relations.push(PlanRelations {
                        page_id: pages[path].clone(),
                        property_id: property_id.clone(),
                        target_page_ids,
                    });
                    continue;
                }
                (KindOf::Checkbox, Value::Bool(value)) => {
                    PlanPropertyValue::Checkbox { value: *value }
                }
                (KindOf::Number, Value::Number(value, _)) => {
                    PlanPropertyValue::Number { value: *value }
                }
                (KindOf::Date, Value::String(value)) => PlanPropertyValue::Date {
                    value: value.clone(),
                },
                (KindOf::Datetime, Value::String(value)) => PlanPropertyValue::Datetime {
                    value: value.clone(),
                },
                (KindOf::Select, _) => {
                    let Some(option_id) = options.get(&value.display()).cloned() else {
                        continue;
                    };
                    PlanPropertyValue::Select { option_id }
                }
                (KindOf::MultiSelect, _) => PlanPropertyValue::MultiSelect {
                    option_ids: option_ids(value.items().iter().map(Value::display).collect()),
                },
                _ => PlanPropertyValue::Text {
                    value: value.display(),
                },
            };
            values.push(PlanValue::Property {
                property_id: property_id.clone(),
                value: property,
            });
        }
        values
    }
}

fn property_schema(kind: KindOf, data_source_id: &str, many: bool) -> PlanPropertySchema {
    match kind {
        KindOf::Number => PlanPropertySchema::Number,
        KindOf::Checkbox => PlanPropertySchema::Checkbox,
        KindOf::Date => PlanPropertySchema::Date,
        KindOf::Datetime => PlanPropertySchema::Datetime,
        KindOf::Select => PlanPropertySchema::Select,
        KindOf::MultiSelect => PlanPropertySchema::MultiSelect,
        KindOf::Relation => PlanPropertySchema::Relation {
            target_data_source_id: data_source_id.into(),
            many,
        },
        KindOf::Text | KindOf::Tags | KindOf::Status => PlanPropertySchema::Text,
    }
}

pub(super) fn relation_target<'a>(
    links: &Links<'a>,
    path: &'a SourcePath,
    value: &Value,
) -> Option<&'a SourcePath> {
    let link = Wiki::parse(value.string()?)?;
    if link.embed || link.label.is_some() || link.target.contains('#') {
        return None;
    }
    let target = links.lookup(path, &link.target, false)?;
    (target.kind == Kind::Note).then_some(target.path)
}

pub(super) fn tag_names(value: &Value) -> Vec<String> {
    value
        .items()
        .iter()
        .flat_map(|entry| {
            let name = entry.display();
            // Obsidian accepts comma-separated tags in a scalar, and one tag per YAML list item.
            let tags = if matches!(value, Value::List(_)) {
                vec![name.as_str()]
            } else {
                name.split(',').collect()
            };
            tags.into_iter()
                .map(|tag| tag.trim().trim_start_matches('#').to_owned())
                .filter(|tag| !tag.is_empty())
                .collect::<Vec<_>>()
        })
        .collect()
}

fn stable_field_key(path: &SourcePath, field: &str) -> String {
    format!("{}:{path}#{field}", path.as_str().len())
}

fn stage(name: &str) -> Option<WorkflowStage> {
    Some(
        match name
            .trim()
            .to_ascii_lowercase()
            .replace(['-', '_'], " ")
            .as_str()
        {
            "inbox" | "triage" | "new" => WorkflowStage::Triage,
            "todo" | "to do" | "not started" | "backlog" | "planned" | "next" => {
                WorkflowStage::Plan
            }
            "doing" | "in progress" | "active" | "reading" | "started" | "wip" => {
                WorkflowStage::Doing
            }
            "review" | "in review" | "waiting" => WorkflowStage::Review,
            "done" | "complete" | "completed" | "finished" | "read" => WorkflowStage::Done,
            "canceled" | "cancelled" | "dropped" | "abandoned" | "archived" => {
                WorkflowStage::Canceled
            }
            _ => return None,
        },
    )
}
