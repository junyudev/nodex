import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  getDatabaseViewWindowStore,
  type LocalProjectionCursor,
} from "./database-view-window-store";
import type {
  DatabaseViewPresentationOverride,
  DatabaseViewRulesOverride,
} from "../../shared/database-kernel";
import { readDatabaseViewPersonalPreferences } from "./database-view-personal-preferences";
import { projectDatabaseViewDefinition } from "./database-definition-projection";
import { useUncoveredDefinitionOperations } from "./use-definition-writes";

/** Reads a View ahead of its first use, with the settings it will open with. */
export async function warmDatabaseView(projectId: string, databaseViewId: string): Promise<void> {
  const { rulesOverride, presentationOverride } = await readDatabaseViewPersonalPreferences(
    projectId,
    databaseViewId,
  );
  const store = getDatabaseViewWindowStore(projectId, databaseViewId);
  store.setPreferencesOverride({ rulesOverride, presentationOverride });
  await store.ensureFresh();
}

interface UseDatabaseViewWindowOptions {
  readonly projectId: string;
  readonly databaseViewId: string;
  /** False until the person's own settings are known, so the first read already uses them. */
  readonly enabled: boolean;
  /** The person's own settings; null reads the View as saved. */
  readonly presentationOverride: DatabaseViewPresentationOverride | null;
  readonly rulesOverride: DatabaseViewRulesOverride | null;
}

export function useDatabaseViewWindow({
  projectId,
  databaseViewId,
  enabled,
  presentationOverride,
  rulesOverride,
}: UseDatabaseViewWindowOptions) {
  const store = useMemo(
    () => getDatabaseViewWindowStore(projectId, databaseViewId),
    [databaseViewId, projectId],
  );

  useEffect(() => {
    if (enabled)
      store.setPreferencesOverride({
        rulesOverride: rulesOverride ?? {},
        presentationOverride: presentationOverride ?? {},
      });
  }, [enabled, presentationOverride, rulesOverride, store]);

  const subscribe = useCallback(
    (listener: () => void) => (enabled ? store.subscribe(listener) : () => undefined),
    [enabled, store],
  );
  const state = useSyncExternalStore(subscribe, store.getSnapshot);

  const refresh = useCallback(
    async (minimum?: number | LocalProjectionCursor) => {
      await store.fetch(minimum);
    },
    [store],
  );
  const refreshCanonicalDatabaseView = useCallback(
    async (minimum?: LocalProjectionCursor) => {
      if (!(await store.fetch(minimum)))
        throw new Error("The Database View could not refresh its canonical projection.");
    },
    [store],
  );

  const definitionOperations = useUncoveredDefinitionOperations(state.databaseView);
  const databaseView = useMemo(
    () =>
      state.databaseView && projectDatabaseViewDefinition(state.databaseView, definitionOperations),
    [definitionOperations, state.databaseView],
  );

  return {
    /** The rows read from Core, under the View's definition with this window's own changes to it. */
    databaseView,
    /** The settings the shown rows were read with, before this window's later changes to them. */
    rowsRead: useMemo(
      () =>
        state.databaseView && {
          config: state.databaseView.query.view.config,
          preferencesOverride: state.rowsPreferencesOverride,
        },
      [state.databaseView, state.rowsPreferencesOverride],
    ),
    canonicalDatabaseView: state.databaseView,
    canonicalReadGeneration: state.canonicalReadGeneration,
    loading: state.loading,
    error: state.error,
    groupPagination: state.groupPagination,
    setSearchQuery: store.setSearchQuery,
    refresh,
    refreshCanonicalDatabaseView,
    loadMoreGroup: store.loadMoreGroup,
  };
}
