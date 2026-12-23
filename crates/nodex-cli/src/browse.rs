use crate::content_context::{ContentContext, ProjectSelector};
use crate::data_source::WindowArgs;
use crate::deeplink::{NodexDeepLinkKind, page_url, resource_url};
use crate::error::{CliError, CliErrorCode};
use crate::runtime::{
    CommandOutput, ContentScope, resolve_content_selector, unwrap_database, unwrap_library,
};
use clap::Args;
use nodex_core_contracts::collection::{CollectionWindowRequest, MAX_COLLECTION_WINDOW_ITEMS};
use nodex_core_contracts::database::{
    DatabaseDataSourceQuery, DatabaseRead, DatabaseReadValue, DatabaseViewFilter,
    DatabaseViewFilterGroupOperator,
};
use nodex_core_contracts::library::{LibraryNavigationParent, LibraryRead, LibraryReadValue};
use nodex_core_protocol::client::CoreClient;
use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Args)]
pub struct BrowseArgs {
    /// Page, Database or `library`; `database` means the selected Project's Database.
    pub target: String,
    #[command(flatten)]
    pub window: WindowArgs,
}
#[derive(Serialize, utoipa::ToSchema)]
#[serde(tag = "scope", rename_all = "snake_case")]
pub(crate) enum BrowseOutput {
    DirectChildren {
        parent: LibraryNavigationParent,
        items: Vec<BrowseChild>,
        next_cursor: Option<String>,
        has_more: bool,
        total: u64,
    },
    DirectDataSourcePages {
        database_id: String,
        data_source_id: String,
        items: Vec<BrowsePage>,
        next_cursor: Option<String>,
        has_more: bool,
        projection: nodex_core_contracts::events::ProjectionSnapshotAuthority,
    },
}
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct BrowseChild {
    #[serde(flatten)]
    node: nodex_core_contracts::library::LibraryNavigationNode,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

impl BrowseChild {
    /// One tree line: kind, title, identity, and whether there is more below.
    pub fn label(&self) -> String {
        use nodex_core_contracts::library::LibraryNavigationNode::*;
        match &self.node {
            Page {
                page_id,
                title,
                has_children,
                ..
            } => format!(
                "Page {title} @{page_id}{}",
                if *has_children { " …" } else { "" }
            ),
            Database {
                database_id, title, ..
            } => format!("Database {title} @{database_id} …"),
            Canvas {
                canvas_id, title, ..
            } => format!("Canvas {title} @{canvas_id}"),
            View { view_id, title, .. } => format!("View {title} @{view_id}"),
        }
    }
}

impl TryFrom<nodex_core_contracts::library::LibraryNavigationNode> for BrowseChild {
    type Error = CliError;

    fn try_from(
        node: nodex_core_contracts::library::LibraryNavigationNode,
    ) -> Result<Self, CliError> {
        use nodex_core_contracts::library::LibraryNavigationNode::*;
        let url = match &node {
            Page { page_id, .. } => Some(page_url(page_id)?),
            View { view_id, .. } => Some(resource_url(NodexDeepLinkKind::View, view_id)?),
            Database { .. } | Canvas { .. } => None,
        };
        Ok(Self { node, url })
    }
}
#[derive(Serialize, utoipa::ToSchema)]
pub(crate) struct BrowsePage {
    pub kind: &'static str,
    pub page_id: String,
    pub url: String,
    pub page_key: Option<String>,
    pub title: String,
}
fn output(value: BrowseOutput) -> Result<CommandOutput, CliError> {
    serde_json::to_value(value)
        .map(CommandOutput::Json)
        .map_err(internal)
}
pub(crate) fn execute(
    client: &CoreClient,
    projects: &ProjectSelector,
    args: BrowseArgs,
) -> Result<CommandOutput, CliError> {
    let context = projects.context(client)?;
    let database_id = match resolve_content_selector(client, &context, &args.target)? {
        ContentScope::Database { database_id } => database_id,
        ContentScope::Page { page_id } => {
            let parent = LibraryNavigationParent::Page { page_id };
            return direct_children(client, &context, parent, args.window);
        }
        ContentScope::Library => {
            let parent = LibraryNavigationParent::Library;
            return direct_children(client, &context, parent, args.window);
        }
    };
    let source_id = unique_active_source(client, context.project_id(), &database_id)?;
    let snapshot = unwrap_database(client.database_read(
        context.project_id(),
        DatabaseRead::DataSourceQuery {
            data_source_id: source_id.clone(),
            query: DatabaseDataSourceQuery {
                cursor: args.window.after,
                limit: args.window.limit,
                projection_property_ids: Some(Vec::new()),
                filter: DatabaseViewFilter::Group {
                    operator: DatabaseViewFilterGroupOperator::And,
                    children: Vec::new(),
                },
                sort: Vec::new(),
            },
        },
    ))?;
    let DatabaseReadValue::DataSourceQuery { value } = snapshot.value else {
        return Err(internal("unexpected Data Source rows"));
    };
    let items = value
        .rows
        .items
        .into_iter()
        .map(|row| {
            Ok(BrowsePage {
                kind: "page",
                url: page_url(&row.page_id)?,
                page_id: row.page_id,
                page_key: row.page_key,
                title: row.title,
            })
        })
        .collect::<Result<_, CliError>>()?;
    output(BrowseOutput::DirectDataSourcePages {
        database_id,
        data_source_id: source_id,
        items,
        has_more: value.rows.next_cursor.is_some(),
        next_cursor: value.rows.next_cursor,
        projection: value.projection,
    })
}
fn direct_children(
    client: &CoreClient,
    context: &ContentContext,
    parent: LibraryNavigationParent,
    window: WindowArgs,
) -> Result<CommandOutput, CliError> {
    let result = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::Children {
            parent,
            cursor: window.after,
            limit: window.limit,
            force_include_target: None,
        },
    ))?;
    let LibraryReadValue::Children {
        parent,
        items,
        next_cursor,
        has_more,
        total,
    } = result.value
    else {
        return Err(internal("unexpected child window"));
    };
    output(BrowseOutput::DirectChildren {
        parent,
        items: items
            .into_iter()
            .map(BrowseChild::try_from)
            .collect::<Result<_, _>>()?,
        next_cursor,
        has_more,
        total,
    })
}
fn unique_active_source(
    client: &CoreClient,
    project_id: Option<&str>,
    database_id: &str,
) -> Result<String, CliError> {
    let mut after = None;
    let mut found = None;
    loop {
        let result = unwrap_database(client.database_read(
            project_id,
            DatabaseRead::DataSourceWindow {
                database_id: database_id.to_owned(),
                window: CollectionWindowRequest {
                    after,
                    first: Some(MAX_COLLECTION_WINDOW_ITEMS),
                },
            },
        ))?;
        let DatabaseReadValue::DataSourceWindow { data_sources } = result.value else {
            return Err(internal("unexpected Data Source window"));
        };
        for source in data_sources
            .items
            .into_iter()
            .filter(|source| source.lifecycle == "active")
        {
            if found.is_some() {
                return Err(CliError::new(
                    CliErrorCode::ScopeAmbiguous,
                    "Database has multiple active Data Sources; use data-source list and query a stable identity",
                ));
            }
            found = Some(source.data_source_id);
        }
        let Some(cursor) = data_sources.next_cursor else {
            break;
        };
        after = Some(cursor);
    }
    found.ok_or_else(|| {
        CliError::new(
            CliErrorCode::ScopeNotFound,
            "Database has no active Data Source",
        )
    })
}
fn internal(error: impl std::fmt::Display) -> CliError {
    CliError::new(CliErrorCode::Internal, error.to_string())
}
