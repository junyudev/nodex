//! Commits changes to the calendars a Member subscribes to.
use nodex_core_contracts::schedule::CalendarFeedAnswer;
use nodex_core_contracts::{BoundModuleContext, LocalProjectionScope, ModuleName};
use rusqlite::Connection;

use super::LibraryApplyOutcome;
use super::mutation::{MutationEffects, library_commit_result, seal_mutation, sqlite_now};
use crate::infrastructure::durable_mutation::{self, OperationIdentity};
use crate::infrastructure::local_commit;
use crate::infrastructure::sqlite::StoreError;
use crate::schedule::feed::{self, Subscriber};

pub(super) enum SubscriptionRequest<'a> {
    Put { url: &'a str, name: Option<&'a str> },
    Remove,
    Record(&'a CalendarFeedAnswer),
}

pub(super) fn apply(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    subscription_id: &str,
    request: SubscriptionRequest<'_>,
) -> Result<LibraryApplyOutcome, StoreError> {
    let member_id = crate::infrastructure::actors::requesting_member(connection, context)?;
    let now = sqlite_now(connection)?;
    let result = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::Library,
            module_name: "library",
            operation_id,
            intent_hash: request_hash,
            store_epoch,
            committed_at: &now,
            context,
        },
        |scope| {
            let subscriber = Subscriber {
                library_id: &context.library_id.0,
                member_id: &member_id,
            };
            let (operation_kind, visible) = match request {
                SubscriptionRequest::Put { url, name } => {
                    feed::put(connection, &subscriber, subscription_id, url, name, &now)?;
                    ("put_calendar_subscription", true)
                }
                SubscriptionRequest::Remove => {
                    feed::remove(connection, &subscriber, subscription_id)?;
                    ("remove_calendar_subscription", true)
                }
                SubscriptionRequest::Record(answer) => (
                    "record_calendar_feed",
                    feed::record(connection, &subscriber, subscription_id, answer, &now)?,
                ),
            };
            if visible {
                local_commit::require_projection_read(
                    connection,
                    scope.evidence(),
                    LocalProjectionScope::Library {
                        library_id: context.library_id.0.clone(),
                    },
                )?;
            }
            seal_mutation(
                scope,
                context,
                operation_id,
                MutationEffects {
                    operation_kind,
                    change_kind: "library.changed",
                    did_mutate: true,
                    committed_at: now.clone(),
                    ..Default::default()
                },
            )
        },
    )?;
    library_commit_result(connection, result)
}
