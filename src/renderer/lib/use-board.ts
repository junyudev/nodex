import { useCallback, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { getBoardProjectStore, type LocalProjectionCursor } from "./board-store";
import type {
  DatabaseViewPresentationOverride,
  DatabaseViewRulesOverride,
} from "../../shared/database-kernel";
import { projectDatabaseViewDefinition } from "./database-definition-projection";
import { useUncoveredDefinitionOperations } from "./use-definition-writes";

interface UseBoardOptions {
  projectId: string;
  databaseViewId?: string;
  enabled?: boolean;
  /**
   * Only the Database View presentation owner should provide this option.
   * Omitting it leaves a shared Board store's current presentation untouched;
   * passing `null` explicitly restores the durable View presentation.
   */
  presentationOverride?: DatabaseViewPresentationOverride | null;
  rulesOverride?: DatabaseViewRulesOverride | null;
  presentationOverrideReady?: boolean;
}

export function useBoard(options: UseBoardOptions) {
  const ownsPresentationOverride = Object.prototype.hasOwnProperty.call(
    options,
    "presentationOverride",
  );
  const ownsRulesOverride = Object.prototype.hasOwnProperty.call(options, "rulesOverride");
  const {
    projectId,
    databaseViewId,
    enabled = true,
    presentationOverride,
    rulesOverride,
    presentationOverrideReady = true,
  } = options;
  const store = useMemo(
    () => getBoardProjectStore(projectId, databaseViewId ?? null),
    [databaseViewId, projectId],
  );
  const setPresentationOverride = useCallback(
    (next: DatabaseViewPresentationOverride | null) => {
      store.setPresentationOverride(next && Object.keys(next).length > 0 ? next : null);
    },
    [store],
  );
  const setRulesOverride = useCallback(
    (next: DatabaseViewRulesOverride | null) => {
      store.setRulesOverride(next && Object.keys(next).length > 0 ? next : null);
    },
    [store],
  );

  useEffect(() => {
    if (!ownsPresentationOverride || !presentationOverrideReady) return;
    setPresentationOverride(presentationOverride ?? null);
  }, [
    ownsPresentationOverride,
    presentationOverride,
    presentationOverrideReady,
    setPresentationOverride,
  ]);

  useEffect(() => {
    if (!ownsRulesOverride || !presentationOverrideReady) return;
    setRulesOverride(rulesOverride ?? null);
  }, [ownsRulesOverride, presentationOverrideReady, rulesOverride, setRulesOverride]);

  const subscribe = useCallback(
    (listener: () => void) => (enabled ? store.subscribe(listener) : () => undefined),
    [enabled, store],
  );
  const snapshot = useSyncExternalStore(subscribe, store.getSnapshot);

  useLayoutEffect(() => {
    if (!enabled || snapshot.materializationRenderToken === null) return;
    store.markRendered(snapshot.materializationRenderToken);
  }, [enabled, snapshot.materializationRenderToken, store]);

  const fetchBoard = useCallback(
    async (minimum: number | LocalProjectionCursor = 0) => {
      await store.fetchBoard(minimum);
    },
    [store],
  );
  const refreshCanonicalDatabaseView = useCallback(
    async (minimum?: LocalProjectionCursor) => {
      if (!(await store.fetchBoard(minimum)))
        throw new Error("The Database View could not refresh its canonical projection.");
    },
    [store],
  );

  const loadMoreGroup = useCallback(
    async (scopeKey: string) => {
      await store.loadMoreGroup(scopeKey);
    },
    [store],
  );

  const definitionOperations = useUncoveredDefinitionOperations(snapshot.databaseView);
  const databaseView = useMemo(
    () =>
      snapshot.databaseView &&
      projectDatabaseViewDefinition(snapshot.databaseView, definitionOperations),
    [definitionOperations, snapshot.databaseView],
  );

  return {
    databaseView,
    /** The settings the shown rows were read with, before this window's later changes to them. */
    rowsRead: useMemo(
      () =>
        snapshot.databaseView && {
          config: snapshot.databaseView.query.view.config,
          preferencesOverride: snapshot.rowsPreferencesOverride,
        },
      [snapshot.databaseView, snapshot.rowsPreferencesOverride],
    ),
    canonicalDatabaseView: snapshot.canonicalDatabaseView,
    canonicalReadGeneration: snapshot.canonicalReadGeneration,
    loading: snapshot.loading,
    error: snapshot.error,
    groupPagination: snapshot.groupPagination,
    setPresentationOverride,
    setRulesOverride,
    setSearchQuery: store.setSearchQuery,
    refresh: fetchBoard,
    refreshCanonicalDatabaseView,
    loadMoreGroup,
  };
}
