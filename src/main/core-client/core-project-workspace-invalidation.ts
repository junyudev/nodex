import type { ProjectCatalogChangeKind } from "../../shared/core-modules/project-workspace-module";
import type { ProjectSessionsChangeEvent, ProjectsChangeEvent } from "../../shared/ipc-api";
import type { CoreProjectWorkspaceInvalidation } from "../core-runtime/CoreApplicationEventProjection";

const projectChangeType = (kind: ProjectCatalogChangeKind): ProjectsChangeEvent["changeType"] => {
  switch (kind) {
    case "created":
      return "create";
    case "metadata_updated":
      return "metadata";
    case "sources_updated":
      return "sources";
    case "lifecycle_updated":
      return "lifecycle";
    case "reordered":
      return "reorder";
    case "pin_updated":
      return "pin";
  }
};

// These operations change data or ordering within a lane without changing its membership.
const rowOperations = new Set([
  "rename_session",
  "set_session_fallback_title",
  "set_session_snooze",
  "consume_session_snooze",
  "record_session_activity",
  "link_session_page",
  "unlink_session_page",
  "set_thread_execution_location",
  "update_thread_metadata",
  "upsert_thread_metadata",
]);
const observationOperations = new Set([
  "record_session_execution",
  "report_page_work",
  "accept_page_work",
]);

export interface CoreWorkspaceNotificationPlan {
  readonly project?: ProjectsChangeEvent;
  readonly sessions?: ProjectSessionsChangeEvent;
  readonly invalidateStandaloneRoots: boolean;
}

export function planCoreWorkspaceNotifications(
  event: CoreProjectWorkspaceInvalidation,
): CoreWorkspaceNotificationPlan {
  const project = event.projectCatalogChange
    ? {
        changeType: projectChangeType(event.projectCatalogChange),
        ...(event.projectIds.length === 1 ? { projectId: event.projectIds[0] } : {}),
      }
    : undefined;
  const sessions: ProjectSessionsChangeEvent | undefined =
    event.sessionSummaryScopes.length > 0 || event.sessionDetailIds.length > 0
      ? {
          summaryScopes: event.sessionSummaryScopes,
          detailInvalidation: {
            kind: "sessions",
            sessionIds: event.sessionDetailIds,
          },
          changeType: "update",
          ...(event.operationKind === "delete_session" &&
            event.sessionDetailIds.length > 0 && {
              deletedSessionIds: event.sessionDetailIds,
            }),
          ...(event.revision !== undefined && {
            catalog: {
              kind: observationOperations.has(event.operationKind ?? "")
                ? "observation"
                : rowOperations.has(event.operationKind ?? "")
                  ? "rows"
                  : "structure",
              revision: event.revision,
              pageIds: event.pageIds ?? [],
              threadIds: event.threadIds,
            },
          }),
        }
      : undefined;
  const invalidateStandaloneRoots =
    event.projectCatalogChange === "created" || event.projectCatalogChange === "lifecycle_updated";
  return { project, sessions, invalidateStandaloneRoots };
}

export const allProjectSessionInvalidation = (revision?: number): ProjectSessionsChangeEvent => ({
  ...(revision !== undefined && {
    catalog: { kind: "structure", revision, pageIds: [], threadIds: [] },
  }),
  summaryScopes: [{ kind: "all" }],
  detailInvalidation: { kind: "all" },
  changeType: "update",
});
