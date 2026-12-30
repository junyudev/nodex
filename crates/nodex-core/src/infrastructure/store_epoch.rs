//! A Store epoch names one uninterrupted line of local history. Undo, clipboard and editor
//! lifetimes are capabilities of that line: a later epoch can neither redeem nor release them. This
//! Module is therefore the only writer of an existing epoch, and ends them in the same transaction.

use rusqlite::{Connection, params};

use super::sqlite::{StoreError, StoreErrorCode};

/// Starts a new line of history whose name nothing outside this Store has to know.
pub(crate) fn rotate(connection: &Connection, now: &str) -> Result<(), StoreError> {
    let identity = crate::domain::identity::random_uuid_v7()
        .map_err(|_| internal("Store epoch entropy is unavailable"))?;
    replace(connection, &format!("epoch:{identity}"), now)
}

/// Starts the line of history named `epoch`.
pub(crate) fn replace(connection: &Connection, epoch: &str, now: &str) -> Result<(), StoreError> {
    if connection.is_autocommit() {
        return Err(internal(
            "Store epoch replacement requires an outer transaction",
        ));
    }
    // Upgrades reach this through Store revisions before 159, which record no lifetimes to end.
    let records_lifetimes: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'editor_history_owners')",
        [],
        |row| row.get(0),
    )?;
    if records_lifetimes {
        while crate::library::prepare_editor_history_replacement_step(connection)? {}
        crate::library::discard_replaced_editor_history(connection)?;
    }
    // An upgrade can meet a Store that was never opened: it has no epoch yet, so none is replaced.
    connection.execute(
        "UPDATE block_store_metadata SET store_epoch = ?1, updated_at = ?2 WHERE id = 1",
        params![epoch, now],
    )?;
    Ok(())
}

fn internal(message: &'static str) -> StoreError {
    StoreError::new(StoreErrorCode::Internal, message, false)
}
