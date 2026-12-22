import type { Project } from "./types";
import type { DatabaseViewRenderModel } from "./database-view-render-model";
import type { PageCreateTarget } from "./page-create-target-registry";

export interface MaterializePageCreateTargetInput {
  readonly surfaceId: string;
  readonly panelTabId: string;
  readonly project: Pick<Project, "id" | "name" | "appearance">;
  readonly databaseView: DatabaseViewRenderModel | null;
  readonly clientSessionId: string;
}

/**
 * Builds the immutable authoring context for a mounted View. The access-context
 * guard prevents a stale store snapshot from being registered for another Project.
 */
export function materializePageCreateTarget({
  surfaceId,
  panelTabId,
  project,
  databaseView,
  clientSessionId,
}: MaterializePageCreateTargetInput): PageCreateTarget | null {
  if (!databaseView) return null;
  if (databaseView.routingContext.kind !== "project") return null;
  if (databaseView.routingContext.projectId !== project.id) return null;

  return {
    surfaceId,
    panelTabId,
    project: {
      id: project.id,
      name: project.name,
      appearance: project.appearance,
    },
    databaseViewId: databaseView.databaseViewId,
    libraryId: databaseView.libraryId,
    storeEpoch: databaseView.storeEpoch,
    dataSourceId: databaseView.dataSourceId,
    placementViewId: databaseView.query.database.defaultViewId ?? databaseView.databaseViewId,
    clientSessionId,
    routingContext: databaseView.routingContext,
    properties: databaseView.query.properties,
  };
}
