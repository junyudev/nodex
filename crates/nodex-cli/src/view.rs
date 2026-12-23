use crate::content_context::ContentContext;
use crate::error::{CliError, CliErrorCode};
use crate::runtime::unwrap_database;
use nodex_core_contracts::collection::{CollectionWindowRequest, MAX_COLLECTION_WINDOW_ITEMS};
use nodex_core_contracts::database::{DatabaseRead, DatabaseReadValue};
use nodex_core_protocol::client::CoreClient;

pub(crate) fn resolve_view_selector(
    client: &CoreClient,
    context: &ContentContext,
    selector: &str,
) -> Result<String, CliError> {
    if let Some(id) = crate::data_source::read_identity(
        client,
        context.project_id(),
        selector,
        DatabaseRead::View {
            view_id: crate::data_source::stable_id(selector)?,
        },
    )? {
        return Ok(id);
    }
    let database_id = context
        .default_database("View names are looked up there; pass the View ID or --project.")?;
    let mut candidates = Vec::new();
    let mut after = None;
    loop {
        let snapshot = unwrap_database(client.database_read(
            context.project_id(),
            DatabaseRead::ViewDescriptorWindow {
                database_id: database_id.to_owned(),
                window: CollectionWindowRequest {
                    after,
                    first: Some(MAX_COLLECTION_WINDOW_ITEMS),
                },
            },
        ))?;
        let DatabaseReadValue::ViewDescriptorWindow { views } = snapshot.value else {
            return Err(internal("unexpected View catalog"));
        };
        candidates.extend(
            views
                .items
                .into_iter()
                .map(|view| (view.view_id, view.name)),
        );
        crate::data_source::enforce_selector_budget(candidates.len())?;
        after = views.next_cursor;
        if after.is_none() {
            break;
        }
    }
    crate::data_source::select_identity(selector, "View", candidates)
}

fn internal(error: impl std::fmt::Display) -> CliError {
    CliError::new(CliErrorCode::Internal, error.to_string())
}
