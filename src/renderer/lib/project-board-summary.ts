import { readDatabasePropertyOptions } from "../../shared/database-property-options";
import type { DatabaseViewWindowSnapshot } from "../../shared/database-views";
import { WORKFLOW_STATUS_ORDER, resolveWorkflowStatusName } from "../../shared/workflow-status";
import type { BoardSummarySnapshot } from "./types";

/** Arranges a window of a Project's Pages by Status, as Page pickers list them. */
export function summarizeProjectBoard(window: DatabaseViewWindowSnapshot): BoardSummarySnapshot {
  const statusOptions = window.query.properties.flatMap((property) =>
    property.propertyId === "status" ? readDatabasePropertyOptions(property) : [],
  );
  return {
    projectId: window.projectId,
    libraryId: window.libraryId,
    databaseId: window.databaseId,
    dataSourceId: window.dataSourceId,
    viewId: window.viewId,
    storeEpoch: window.storeEpoch,
    commitSeq: window.commitSeq,
    board: {
      columns: WORKFLOW_STATUS_ORDER.map((status) => ({
        id: status,
        name: resolveWorkflowStatusName(status, statusOptions),
        cards: window.rows.flatMap(({ page }) => (page.status === status ? [page] : [])),
      })),
    },
  };
}
