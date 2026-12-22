import { rendererSpaceId } from "./renderer-space";
import { CoreApiError, readDatabaseViewGroups, readDatabaseViewWindow } from "./api";
import type {
  DatabaseViewGroupScopeInput,
  DatabaseViewGroupsInput,
  DatabaseViewGroupsSnapshot,
  DatabaseViewWindowInput,
  DatabaseViewWindowSnapshot,
} from "../../shared/database-views";
import type {
  DatabaseViewPreferencesOverride,
  DatabaseViewPresentationOverride,
  DatabaseViewRulesOverride,
} from "../../shared/database-kernel";
import {
  UNGROUPED_SCOPE_KEY,
  buildDatabaseViewWindowRenderModel,
  groupScopeKeyForPath,
  type DatabaseViewRenderModel,
} from "./database-view-render-model";
import { getRendererProjectionInvalidationRegistry } from "./projection-invalidation-service";
import type {
  ProjectionInvalidationCause,
  ProjectionInvalidationRegistry,
} from "./projection-invalidation-registry";
import {
  projectionCoordinateFromSnapshot,
  type ProjectionCoordinate,
  type ProjectionEffect,
} from "../../shared/projection-stream";
import { CausalProjectionRuntime, type ProjectionRepairRequest } from "./causal-projection-runtime";
import { projectCoreDatabaseQueryRow } from "../../shared/core-database-row-projection";
import { mapWithConcurrency } from "./map-with-concurrency";
import { databaseViewPrimaryManualOrderDirection } from "../../shared/database-view-presentation";

const FRESHNESS_MS = 30_000;
const GROUP_WINDOW_FIRST = 50;
const GROUP_WINDOW_MAX_FIRST = 200;
const CONSISTENT_WINDOW_READ_ATTEMPTS = 4;
const MAX_RETAINED_STORES = 32;
const GROUP_WINDOW_READ_CONCURRENCY = 8;

/** Whether a person's own settings change which Pages show, or in which group. */
const changesMembership = (override: DatabaseViewPreferencesOverride | null): boolean =>
  override !== null &&
  (override.rulesOverride.propertyFilters !== undefined ||
    override.rulesOverride.advancedFilter !== undefined ||
    override.presentationOverride.group !== undefined ||
    override.presentationOverride.subgroup !== undefined ||
    override.presentationOverride.completion !== undefined ||
    override.presentationOverride.hierarchy !== undefined);

const changesProjectionCoordinate = (override: DatabaseViewPreferencesOverride | null): boolean =>
  override !== null &&
  (changesMembership(override) ||
    override.rulesOverride.sorts !== undefined ||
    override.presentationOverride.groupDirection !== undefined ||
    override.presentationOverride.display !== undefined);

/**
 * Stable key of one independently paged group window; see the definitions in
 * `database-view-render-model.ts`, which every render column also carries.
 */
export type GroupWindowScopeKey = string;

export interface ColumnPaginationState {
  readonly scopeKey: GroupWindowScopeKey;
  readonly loadedRows: number;
  readonly totalRows: number | null;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
}

export interface DatabaseViewWindowState {
  /** The rows read from Core, with the View they were read for. */
  readonly databaseView: DatabaseViewRenderModel | null;
  readonly canonicalReadGeneration: number;
  /** The personal settings the shown rows were read with. */
  readonly rowsPreferencesOverride: DatabaseViewPreferencesOverride | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly groupPagination: ReadonlyMap<GroupWindowScopeKey, ColumnPaginationState>;
}

const EMPTY_STATE: DatabaseViewWindowState = {
  databaseView: null,
  canonicalReadGeneration: 0,
  rowsPreferencesOverride: null,
  loading: true,
  error: null,
  groupPagination: new Map(),
};

/** A local commit that a read must reach before its rows can replace what is shown. */
export interface LocalProjectionCursor {
  readonly storeEpoch: string;
  readonly commitSeq: number;
}

type StoreListener = () => void;

type ReadViewWindowFn = (
  projectId: string,
  input: DatabaseViewWindowInput,
) => Promise<DatabaseViewWindowSnapshot>;
type ReadViewGroupsFn = (
  projectId: string,
  input: DatabaseViewGroupsInput,
) => Promise<DatabaseViewGroupsSnapshot>;
type NowFn = () => number;

export interface DatabaseViewWindowStoreDependencies {
  readViewWindow: ReadViewWindowFn;
  readViewGroups: ReadViewGroupsFn;
  getProjectionInvalidationRegistry: () => ProjectionInvalidationRegistry | null;
  now: NowFn;
}

const defaultDependencies: DatabaseViewWindowStoreDependencies = {
  readViewWindow: readDatabaseViewWindow,
  readViewGroups: readDatabaseViewGroups,
  getProjectionInvalidationRegistry: getRendererProjectionInvalidationRegistry,
  now: () => Date.now(),
};

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === "string") return new Error(value);
  return new Error("Unknown error");
}

interface GroupWindowScope {
  readonly scopeKey: GroupWindowScopeKey;
  readonly scope: DatabaseViewGroupScopeInput | null;
}

interface GroupWindowState {
  readonly scope: DatabaseViewGroupScopeInput | null;
  readonly snapshot: DatabaseViewWindowSnapshot;
  readonly loadingMore: boolean;
  readonly inlineError: string | null;
}

type ProjectionSnapshot = Pick<DatabaseViewWindowSnapshot, "storeEpoch" | "projection" | "search">;

const hasSameProjectionAuthority = (left: ProjectionSnapshot, right: ProjectionSnapshot): boolean =>
  left.storeEpoch === right.storeEpoch &&
  left.search?.result_key === right.search?.result_key &&
  left.projection.scopeKey === right.projection.scopeKey &&
  left.projection.schemaVersion === right.projection.schemaVersion &&
  left.projection.revision === right.projection.revision &&
  left.projection.effectHash === right.projection.effectHash;

const scopeContainsGroup = (
  scope: DatabaseViewGroupScopeInput | null,
  groupKey: string | null,
  subgroupKey: string | null,
): boolean => {
  if (scope === null) return true;
  return scope.groupKey === groupKey && scope.subgroupKey === subgroupKey;
};

const scopesFromGroups = (groups: DatabaseViewGroupsSnapshot): GroupWindowScope[] => {
  if (groups.truncated) {
    return [{ scopeKey: UNGROUPED_SCOPE_KEY, scope: null }];
  }
  if (!groups.grouped) {
    return [{ scopeKey: UNGROUPED_SCOPE_KEY, scope: null }];
  }
  return groups.groups.map((group) => ({
    scopeKey: groupScopeKeyForPath(group.groupKey, group.subgroupKey),
    scope: {
      kind: "path",
      groupKey: group.groupKey,
      subgroupKey: group.subgroupKey,
    },
  }));
};

/**
 * Composes the loaded group windows into one snapshot for the render model.
 * Continuation state stays per group; the merged snapshot never exposes a
 * global cursor.
 * The invalidation cursor is the oldest window's, so no event is skipped.
 */
const mergeGroupWindows = (
  windows: readonly DatabaseViewWindowSnapshot[],
): DatabaseViewWindowSnapshot | null => {
  const first = windows[0];
  if (!first) return null;
  const projection = first.projection;
  if (
    windows.some(
      (window) =>
        window.storeEpoch !== first.storeEpoch ||
        window.projection.scopeKey !== projection.scopeKey ||
        window.projection.schemaVersion !== projection.schemaVersion ||
        window.projection.revision !== projection.revision ||
        window.projection.effectHash !== projection.effectHash,
    )
  ) {
    throw new Error("Database View windows crossed a projection revision");
  }
  const seenRows = new Set<string>();
  const rows = windows.flatMap((window) =>
    window.rows.filter((row) => {
      if (seenRows.has(row.page.id)) return false;
      seenRows.add(row.page.id);
      return true;
    }),
  );
  const seenQueryRows = new Set<string>();
  const queryRows = windows.flatMap((window) =>
    window.query.rows.filter((row) => {
      if (seenQueryRows.has(row.page.pageId)) return false;
      seenQueryRows.add(row.page.pageId);
      return true;
    }),
  );
  return {
    ...first,
    commitSeq: Math.min(...windows.map((window) => window.commitSeq)),
    projection: {
      ...projection,
      coveredCommitSeq: Math.min(...windows.map((window) => window.projection.coveredCommitSeq)),
    },
    nextCursor: null,
    rows,
    query: { ...first.query, rows: queryRows },
  };
};

const groupPaginationEquals = (
  left: ReadonlyMap<GroupWindowScopeKey, ColumnPaginationState>,
  right: ReadonlyMap<GroupWindowScopeKey, ColumnPaginationState>,
): boolean => {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [scopeKey, state] of left) {
    const other = right.get(scopeKey);
    if (
      !other ||
      other.loadedRows !== state.loadedRows ||
      other.totalRows !== state.totalRows ||
      other.hasMore !== state.hasMore ||
      other.loadingMore !== state.loadingMore ||
      other.error !== state.error
    ) {
      return false;
    }
  }
  return true;
};

const appendWindow = (
  current: DatabaseViewWindowSnapshot,
  next: DatabaseViewWindowSnapshot,
): DatabaseViewWindowSnapshot => {
  if (!hasSameProjectionAuthority(current, next) || current.viewId !== next.viewId) {
    throw new Error("Database View continuation crossed a projection revision");
  }
  const existingIds = new Set(current.rows.map((row) => row.page.id));
  return {
    ...next,
    rows: [...current.rows, ...next.rows.filter((row) => !existingIds.has(row.page.id))],
    query: {
      ...next.query,
      rows: [
        ...current.query.rows,
        ...next.query.rows.filter((row) => !existingIds.has(row.page.pageId)),
      ],
    },
  };
};

/** Reads one Database View from Core and keeps its loaded rows current. */
class DatabaseViewWindowStore {
  private readonly listeners = new Set<StoreListener>();

  private state = EMPTY_STATE;

  private authority: DatabaseViewWindowSnapshot | null = null;

  private databaseView: DatabaseViewRenderModel | null = null;

  private groupWindows = new Map<GroupWindowScopeKey, GroupWindowState>();

  private groupsSnapshot: DatabaseViewGroupsSnapshot | null = null;

  private inFlightFetch: Promise<boolean> | null = null;

  private releaseActiveProjectionInvalidation: (() => void) | null = null;

  private releaseRetainedProjectionInvalidation: (() => void) | null = null;

  private causalProjectionRuntime: CausalProjectionRuntime | null = null;

  private requiredMinimumCommitSeq = 0;

  private requiredMinimumStoreEpoch: string | null = null;

  private canonicalReadGeneration = 0;

  private requiredRefreshGeneration = 0;

  private completedRefreshGeneration = 0;

  private lastFetchedAt = 0;

  private stale = true;

  private searchQuery = "";

  private preferencesOverride: DatabaseViewPreferencesOverride | null = null;

  /**
   * Presentation refreshes keep the last readable projection on screen while
   * Core builds the replacement. This generation separates that retained
   * projection from authority fetched for the current presentation, so the
   * two are never compared as revisions of the same query.
   */
  private presentationGeneration = 0;

  private basePresentationGeneration = 0;

  private basePreferencesOverride: DatabaseViewPreferencesOverride | null = null;

  private projectionGeneration = 0;

  constructor(
    private readonly projectId: string,
    private readonly databaseViewId: string,
    private readonly dependencies: DatabaseViewWindowStoreDependencies,
    private readonly onAccess: () => void,
    private readonly onInactive: () => void,
  ) {}

  private setPreferencesOverride(preferencesOverride: DatabaseViewPreferencesOverride): void {
    if (JSON.stringify(this.preferencesOverride) === JSON.stringify(preferencesOverride)) return;
    this.preferencesOverride = preferencesOverride;
    this.replacePresentation();
  }

  setSearchQuery = (searchQuery: string): void => {
    if (searchQuery === this.searchQuery) return;
    this.searchQuery = searchQuery;
    this.replacePresentation();
  };

  private replacePresentation(): void {
    this.presentationGeneration += 1;
    this.projectionGeneration += 1;
    this.requiredRefreshGeneration += 1;
    this.stale = true;
    // A presentation can select a different projection coordinate. Rebind the
    // complete registration/runtime pair so an existing registration can
    // never retain causal authority for the previous query.
    this.releaseProjectionSubscriptions();
    // A personal presentation edit is a background replacement, not a
    // projection reset. Keep the last readable snapshot until all first windows for
    // the new presentation can replace it atomically.
    this.publish({ loading: false, error: null });
    if (this.listeners.size > 0) void this.fetch();
  }

  setPresentationOverride = (
    presentationOverride: DatabaseViewPresentationOverride | null,
  ): void => {
    this.setPreferencesOverride({
      rulesOverride: this.preferencesOverride?.rulesOverride ?? {},
      presentationOverride: presentationOverride ?? {},
    });
  };

  setRulesOverride = (rulesOverride: DatabaseViewRulesOverride | null): void => {
    this.setPreferencesOverride({
      rulesOverride: rulesOverride ?? {},
      presentationOverride: this.preferencesOverride?.presentationOverride ?? {},
    });
  };

  getSnapshot = (): DatabaseViewWindowState => this.state;

  subscribe = (listener: StoreListener): (() => void) => {
    this.onAccess();
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.ensureProjectionSubscription("active");
      void this.ensureFresh();
    }

    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;

      this.ensureProjectionSubscription("retained");
      this.onInactive();
    };
  };

  isActive(): boolean {
    return this.listeners.size > 0;
  }

  disposeIfInactive(): boolean {
    if (this.listeners.size > 0) return false;
    this.releaseProjectionSubscriptions();
    this.clearInactiveAuthority();
    return true;
  }

  private disposeCausalProjectionRuntime(): void {
    this.causalProjectionRuntime?.dispose();
    this.causalProjectionRuntime = null;
  }

  private clearInactiveAuthority(): void {
    this.projectionGeneration += 1;
    this.authority = null;
    this.databaseView = null;
    this.groupWindows.clear();
    this.groupsSnapshot = null;
    this.inFlightFetch = null;
    this.requiredMinimumCommitSeq = 0;
    this.requiredMinimumStoreEpoch = null;
    this.canonicalReadGeneration = 0;
    this.presentationGeneration = 0;
    this.basePresentationGeneration = 0;
    this.basePreferencesOverride = null;
    this.requiredRefreshGeneration = 0;
    this.completedRefreshGeneration = 0;
    this.lastFetchedAt = 0;
    this.stale = true;
    this.setState(EMPTY_STATE);
  }

  private fenceStoreEpochReplacement(): void {
    this.requiredMinimumCommitSeq = 0;
    this.requiredMinimumStoreEpoch = null;
    this.releaseProjectionSubscriptions();
  }

  private requireMinimumCursor(minimum: number | LocalProjectionCursor): void {
    const cursor =
      typeof minimum === "number"
        ? minimum > 0
          ? {
              storeEpoch: this.requiredMinimumStoreEpoch ?? this.authority?.storeEpoch ?? null,
              commitSeq: minimum,
            }
          : null
        : minimum;
    if (!cursor) return;
    if (cursor.storeEpoch === null) {
      this.requiredMinimumCommitSeq = Math.max(this.requiredMinimumCommitSeq, cursor.commitSeq);
      return;
    }
    if (this.requiredMinimumStoreEpoch !== cursor.storeEpoch) {
      this.requiredMinimumStoreEpoch = cursor.storeEpoch;
      this.requiredMinimumCommitSeq = cursor.commitSeq;
      return;
    }
    this.requiredMinimumCommitSeq = Math.max(this.requiredMinimumCommitSeq, cursor.commitSeq);
  }

  private readInput(
    minimumCommitSeq = 0,
    minimumStoreEpoch: string | null = null,
  ): DatabaseViewGroupsInput {
    return {
      databaseViewId: this.databaseViewId,
      ...(this.preferencesOverride ? { preferencesOverride: this.preferencesOverride } : {}),
      ...(this.searchQuery ? { searchQuery: this.searchQuery } : {}),
      ...(minimumCommitSeq <= 0
        ? {}
        : minimumStoreEpoch
          ? {
              minimumCommitCursor: { storeEpoch: minimumStoreEpoch, commitSeq: minimumCommitSeq },
            }
          : { minimumCommitSeq }),
    };
  }

  /** Span-preserving first-window size: a refresh re-reads what was loaded. */
  private firstForScope(scopeKey: GroupWindowScopeKey): number {
    const loaded = this.groupWindows.get(scopeKey)?.snapshot.rows.length ?? 0;
    return Math.min(Math.max(GROUP_WINDOW_FIRST, loaded), GROUP_WINDOW_MAX_FIRST);
  }

  private async readScopedWindow(
    scope: GroupWindowScope,
    first: number,
    after?: string,
    minimumCommitSeq = 0,
    minimumStoreEpoch: string | null = null,
  ): Promise<DatabaseViewWindowSnapshot> {
    return await this.dependencies.readViewWindow(this.projectId, {
      ...this.readInput(minimumCommitSeq, minimumStoreEpoch),
      ...(scope.scope ? { groupScope: scope.scope } : {}),
      ...(after ? { after } : {}),
      first,
    });
  }

  private async readConsistentFirstWindows(
    minimumCommitSeq: number,
    minimumStoreEpoch: string | null,
  ): Promise<{
    readonly groups: DatabaseViewGroupsSnapshot;
    readonly windows: readonly {
      readonly scope: GroupWindowScope;
      readonly snapshot: DatabaseViewWindowSnapshot;
    }[];
  }> {
    let floor = minimumCommitSeq;
    for (let attempt = 0; attempt < CONSISTENT_WINDOW_READ_ATTEMPTS; attempt += 1) {
      const groups = await this.dependencies.readViewGroups(
        this.projectId,
        this.readInput(floor, minimumStoreEpoch),
      );
      const scopes = scopesFromGroups(groups);
      // An empty grouped View still needs one window for its descriptor.
      const fetchScopes: GroupWindowScope[] =
        scopes.length > 0 ? scopes : [{ scopeKey: UNGROUPED_SCOPE_KEY, scope: null }];
      const windows = await mapWithConcurrency(
        fetchScopes,
        GROUP_WINDOW_READ_CONCURRENCY,
        async (scope) => ({
          scope,
          snapshot: await this.readScopedWindow(
            scope,
            this.firstForScope(scope.scopeKey),
            undefined,
            floor,
            minimumStoreEpoch,
          ),
        }),
      );
      if (windows.every(({ snapshot }) => hasSameProjectionAuthority(groups, snapshot))) {
        return { groups, windows };
      }
      floor = Math.max(
        floor,
        groups.commitSeq,
        groups.projection.coveredCommitSeq,
        ...windows.flatMap(({ snapshot }) => [
          snapshot.commitSeq,
          snapshot.projection.coveredCommitSeq,
        ]),
      );
    }
    throw new Error("Database View changed faster than a consistent window snapshot could be read");
  }

  private rebuildFromGroups(exactRead = false): void {
    const merged = mergeGroupWindows(
      [...this.groupWindows.values()].map((group) => group.snapshot),
    );
    this.authority = merged;
    this.databaseView = merged
      ? buildDatabaseViewWindowRenderModel(merged, {
          windowKey: JSON.stringify(
            [...this.groupWindows].map(([key]) => [key, this.firstForScope(key)]),
          ),
          ...(exactRead ? {} : { boundedRead: this.databaseView?.boundedRead ?? null }),
        })
      : null;
  }

  private fetchOnce = async (
    minimumCommitSeq: number,
    minimumStoreEpoch: string | null,
    refreshGeneration: number,
  ): Promise<boolean> => {
    const projectionGeneration = this.projectionGeneration;
    const { preferencesOverride, presentationGeneration } = this;
    let succeeded = false;
    if (this.databaseView === null && !this.state.loading) {
      this.setState({ ...this.state, loading: true });
    }

    try {
      const { groups, windows } = await this.readConsistentFirstWindows(
        minimumCommitSeq,
        minimumStoreEpoch,
      );
      if (projectionGeneration !== this.projectionGeneration) {
        succeeded = true;
        return true;
      }
      const retainedAuthority = this.authority;
      const currentAuthority =
        this.basePresentationGeneration === presentationGeneration ? retainedAuthority : null;
      const incomingAuthority = windows[0]?.snapshot;
      const storeEpochChanged = Boolean(
        retainedAuthority &&
        incomingAuthority &&
        incomingAuthority.storeEpoch !== retainedAuthority.storeEpoch,
      );
      const crossedRequestedEpoch = Boolean(
        minimumStoreEpoch &&
        incomingAuthority &&
        incomingAuthority.storeEpoch !== minimumStoreEpoch,
      );
      if (storeEpochChanged || crossedRequestedEpoch) {
        // Epochs have independent commit coordinates. Replace every derived
        // authority seam atomically so old receipts can never replay over the
        // freshly opened Store.
        this.fenceStoreEpochReplacement();
      }
      const incomingSeq = Math.min(...windows.map((window) => window.snapshot.commitSeq));
      if (!storeEpochChanged && !crossedRequestedEpoch && incomingSeq < minimumCommitSeq) {
        throw new Error(`Database View read did not reach local commit ${minimumCommitSeq}`);
      }
      if (
        currentAuthority &&
        incomingAuthority &&
        incomingAuthority.storeEpoch === currentAuthority.storeEpoch &&
        incomingAuthority.projection.scopeKey === currentAuthority.projection.scopeKey &&
        (incomingAuthority.projection.revision < currentAuthority.projection.revision ||
          (incomingAuthority.projection.revision === currentAuthority.projection.revision &&
            incomingAuthority.projection.coveredCommitSeq <
              currentAuthority.projection.coveredCommitSeq))
      ) {
        // Every fetched window predates what is already on screen; keep the
        // newer state and only refresh bookkeeping.
        this.lastFetchedAt = this.dependencies.now();
        this.stale = false;
        this.ensureProjectionSubscription();
        this.publish({ loading: false, error: null });
        succeeded = true;
        return true;
      }
      if (
        currentAuthority &&
        incomingAuthority &&
        incomingAuthority.storeEpoch === currentAuthority.storeEpoch &&
        incomingAuthority.projection.scopeKey === currentAuthority.projection.scopeKey &&
        incomingAuthority.projection.revision === currentAuthority.projection.revision &&
        currentAuthority.projection.effectHash !== null &&
        incomingAuthority.projection.effectHash !== null &&
        incomingAuthority.projection.effectHash !== currentAuthority.projection.effectHash
      ) {
        throw new Error("Database View canonical read conflicts with its projection revision");
      }
      this.groupsSnapshot = groups;
      this.groupWindows = new Map(
        windows.map(({ scope, snapshot }) => [
          scope.scopeKey,
          {
            scope: scope.scope,
            snapshot,
            loadingMore: false,
            inlineError: null,
          },
        ]),
      );
      this.rebuildFromGroups(true);
      this.basePresentationGeneration = presentationGeneration;
      this.basePreferencesOverride = preferencesOverride;
      this.canonicalReadGeneration += 1;
      this.lastFetchedAt = this.dependencies.now();
      this.stale = false;
      this.ensureProjectionSubscription();
      this.publish({
        loading: false,
        error: null,
      });
      succeeded = true;
      return true;
    } catch (error) {
      this.stale = true;
      this.publish({
        loading: false,
        error: toError(error).message,
      });
      return false;
    } finally {
      if (succeeded) {
        this.completedRefreshGeneration = Math.max(
          this.completedRefreshGeneration,
          refreshGeneration,
        );
      }
    }
  };

  fetch = async (minimum: number | LocalProjectionCursor = 0): Promise<boolean> => {
    this.requireMinimumCursor(minimum);
    while (true) {
      const requestedMinimumCommitSeq = this.requiredMinimumCommitSeq;
      const requestedMinimumStoreEpoch = this.requiredMinimumStoreEpoch;
      const requestedRefreshGeneration = this.requiredRefreshGeneration;
      let succeeded: boolean;
      if (this.inFlightFetch) {
        succeeded = await this.inFlightFetch;
      } else {
        const inFlight = this.fetchOnce(
          requestedMinimumCommitSeq,
          requestedMinimumStoreEpoch,
          requestedRefreshGeneration,
        );
        this.inFlightFetch = inFlight;
        try {
          succeeded = await inFlight;
        } finally {
          if (this.inFlightFetch === inFlight) this.inFlightFetch = null;
        }
      }
      if (!succeeded) return false;
      if (
        this.requiredMinimumStoreEpoch === requestedMinimumStoreEpoch &&
        this.requiredMinimumCommitSeq <= requestedMinimumCommitSeq &&
        this.completedRefreshGeneration >= requestedRefreshGeneration
      )
        return true;
    }
  };

  /**
   * Silently converges one group from its first window, preserving the loaded
   * span. This is the consumer half of the cursor contract: a rejected
   * continuation is disposable read state, never a user-facing failure.
   */
  private refetchGroup = async (scopeKey: GroupWindowScopeKey): Promise<void> => {
    const group = this.groupWindows.get(scopeKey);
    if (!group) return;
    try {
      const snapshot = await this.readScopedWindow(
        { scopeKey, scope: group.scope },
        this.firstForScope(scopeKey),
        undefined,
        group.snapshot.commitSeq,
        group.snapshot.storeEpoch,
      );
      const current = this.groupWindows.get(scopeKey);
      if (!current) return;
      if (!hasSameProjectionAuthority(snapshot, current.snapshot)) {
        this.stale = true;
        await this.fetch({
          storeEpoch: snapshot.storeEpoch,
          commitSeq: snapshot.projection.coveredCommitSeq,
        }).catch(() => {});
        return;
      }
      if (snapshot.commitSeq < current.snapshot.commitSeq) {
        return;
      }
      this.groupWindows = new Map(this.groupWindows).set(scopeKey, {
        ...current,
        snapshot,
        inlineError: null,
      });
      this.rebuildFromGroups(true);
      this.publish();
    } catch (error) {
      this.setGroupState(scopeKey, { inlineError: toError(error).message });
    }
  };

  private setGroupState(
    scopeKey: GroupWindowScopeKey,
    patch: Partial<Pick<GroupWindowState, "loadingMore" | "inlineError">>,
  ): void {
    const current = this.groupWindows.get(scopeKey);
    if (!current) return;
    this.groupWindows = new Map(this.groupWindows).set(scopeKey, {
      ...current,
      ...patch,
    });
    this.publish();
  }

  loadMoreGroup = async (scopeKey: GroupWindowScopeKey): Promise<void> => {
    if (this.basePresentationGeneration !== this.presentationGeneration) return;
    const group = this.groupWindows.get(scopeKey);
    const after = group?.snapshot.nextCursor;
    if (!group || !after || group.loadingMore || this.inFlightFetch) return;
    this.setGroupState(scopeKey, { loadingMore: true, inlineError: null });
    const generation = this.presentationGeneration;
    try {
      const next = await this.readScopedWindow(
        { scopeKey, scope: group.scope },
        GROUP_WINDOW_FIRST,
        after,
        group.snapshot.commitSeq,
        group.snapshot.storeEpoch,
      );
      const current = this.groupWindows.get(scopeKey);
      if (
        generation !== this.presentationGeneration ||
        !current ||
        current.snapshot.nextCursor !== after
      )
        return;
      if (
        !hasSameProjectionAuthority(next, current.snapshot) ||
        next.viewId !== current.snapshot.viewId
      ) {
        // Continuations are valid only inside one exact projection revision.
        // Dispose the cursor and converge the whole View from first windows.
        this.stale = true;
        await this.fetch({
          storeEpoch: next.storeEpoch,
          commitSeq: next.projection.coveredCommitSeq,
        }).catch(() => {});
        return;
      }
      this.groupWindows = new Map(this.groupWindows).set(scopeKey, {
        ...current,
        snapshot: appendWindow(current.snapshot, next),
        inlineError: null,
      });
      this.rebuildFromGroups(true);
      this.publish({ error: null });
    } catch (error) {
      if (generation !== this.presentationGeneration) return;
      if (error instanceof CoreApiError && error.isCursorRejection({ requestHadCursor: true })) {
        const current = this.groupWindows.get(scopeKey);
        if (current) {
          this.groupWindows = new Map(this.groupWindows).set(scopeKey, {
            ...current,
            snapshot: { ...current.snapshot, nextCursor: null },
          });
        }
        await this.refetchGroup(scopeKey);
        return;
      }
      this.setGroupState(scopeKey, { inlineError: toError(error).message });
    } finally {
      if (generation === this.presentationGeneration)
        this.setGroupState(scopeKey, { loadingMore: false });
    }
  };

  ensureFresh = async (): Promise<void> => {
    const isFresh =
      this.databaseView !== null &&
      !this.stale &&
      this.dependencies.now() - this.lastFetchedAt <= FRESHNESS_MS;
    if (isFresh) return;

    await this.fetch();
  };

  refreshAtLeast = async (minimum: number | LocalProjectionCursor = 0): Promise<boolean> => {
    this.stale = true;
    this.requiredRefreshGeneration += 1;
    return await this.fetch(minimum);
  };

  private projectionCoordinate = (): ProjectionCoordinate | null => {
    const authority = this.authority;
    return authority ? projectionCoordinateFromSnapshot(authority) : null;
  };

  private ensureCausalProjectionRuntime(): CausalProjectionRuntime | null {
    const coordinate = this.projectionCoordinate();
    if (!coordinate) return null;
    if (this.causalProjectionRuntime) return this.causalProjectionRuntime;
    this.causalProjectionRuntime = new CausalProjectionRuntime({
      scopeKey: coordinate.scopeKey,
      schemaVersion: coordinate.schemaVersion,
      getCoordinate: this.projectionCoordinate,
      apply: this.applyProjectionEffect,
      canApply: this.canPlaceProjectionPatch,
      readAtLeast: this.repairProjection,
      onIntegrityFailure: (error) => {
        this.publish({ error: error.message });
      },
    });
    return this.causalProjectionRuntime;
  }

  /**
   * The direction loaded rows follow in the View's own order, or null when their
   * order comes from other sorts or from the person's own settings.
   */
  private manualDirectionOf = (snapshot: DatabaseViewWindowSnapshot): "asc" | "desc" | null =>
    changesProjectionCoordinate(this.basePreferencesOverride)
      ? null
      : databaseViewPrimaryManualOrderDirection(snapshot.query.view.config.rules.sorts);

  /**
   * A patch says where the Page is in the View as saved. Rows read with other
   * groups or filters, or a group with no exact place for the Page, would lose it
   * or show it wrongly until the next read, so those changes wait for that read.
   */
  private canPlaceProjectionPatch = ({ patch }: ProjectionEffect): boolean => {
    if (changesMembership(this.basePreferencesOverride)) return false;
    if (patch?.kind !== "database_row_upsert") return true;
    const windows = [...this.groupWindows.values()];
    const loaded = windows
      .flatMap(({ snapshot }) => snapshot.rows)
      .find((row) => row.page.id === patch.row.id);
    const { effectiveGroupKey, effectiveSubgroupKey } = patch;
    if (!loaded) return true;
    if (loaded.groupKey === effectiveGroupKey && loaded.subgroupKey === effectiveSubgroupKey)
      return true;
    const target = windows.find(({ scope }) =>
      scopeContainsGroup(scope, effectiveGroupKey, effectiveSubgroupKey),
    );
    return target !== undefined && this.manualDirectionOf(target.snapshot) !== null;
  };

  private applyProjectionEffect = (effect: ProjectionEffect): void => {
    const authority = this.authority;
    const patch = effect.patch;
    if (!authority || !patch) {
      throw new Error("Database View projection has no patchable base");
    }
    if (patch.kind !== "database_row_upsert" && patch.kind !== "database_row_remove") {
      throw new Error("Database View received a patch for another projection module");
    }
    if (
      patch.projectId !== this.projectId ||
      patch.databaseId !== authority.databaseId ||
      patch.dataSourceId !== authority.dataSourceId ||
      patch.viewId !== authority.viewId
    ) {
      throw new Error("Database View projection patch targets another scope");
    }

    const pageId = patch.kind === "database_row_upsert" ? patch.row.id : patch.pageId;
    const groupKey =
      patch.kind === "database_row_upsert" ? patch.effectiveGroupKey : patch.groupKey;
    const advanceWindow = (
      snapshot: DatabaseViewWindowSnapshot,
      groupScope: DatabaseViewGroupScopeInput | null,
    ): DatabaseViewWindowSnapshot => {
      const includesUpsert =
        patch.kind === "database_row_upsert" &&
        scopeContainsGroup(groupScope, patch.effectiveGroupKey, patch.effectiveSubgroupKey);
      const existingRow = snapshot.rows.find((row) => row.page.id === pageId);
      const alreadyLoaded = existingRow !== undefined;
      // A singleton patch carries fractional rank, not its index in an
      // effective Property/intrinsic sort. Re-sorting the whole window by that
      // rank would expose a manual-order frame before the required canonical
      // repair. Presentation-changing personal overrides also make the
      // patch's durable group coordinates non-authoritative for this window.
      const manualDirection = this.manualDirectionOf(snapshot);
      const admitsUpsert =
        includesUpsert &&
        (alreadyLoaded ||
          (manualDirection !== null &&
            (snapshot.nextCursor === null || patch.row.order < snapshot.rows.length)));
      const upsertedRow =
        patch.kind === "database_row_upsert"
          ? {
              page: patch.row,
              groupKey:
                manualDirection === null && existingRow
                  ? existingRow.groupKey
                  : patch.effectiveGroupKey,
              subgroupKey:
                manualDirection === null && existingRow
                  ? existingRow.subgroupKey
                  : patch.effectiveSubgroupKey,
              rankKey:
                manualDirection === null && existingRow
                  ? existingRow.rankKey
                  : (patch.rankKey ?? "ffffffffffffffffffffffffffffffff"),
            }
          : null;
      const nextRows =
        manualDirection === null
          ? snapshot.rows.flatMap((row) => {
              if (row.page.id !== pageId) return [row];
              return admitsUpsert && upsertedRow ? [upsertedRow] : [];
            })
          : [
              ...snapshot.rows.filter((row) => row.page.id !== pageId),
              ...(admitsUpsert && upsertedRow ? [upsertedRow] : []),
            ]
              .sort((left, right) => {
                const order =
                  left.rankKey.localeCompare(right.rankKey) ||
                  left.page.id.localeCompare(right.page.id);
                return manualDirection === "asc" ? order : -order;
              })
              .slice(
                0,
                snapshot.nextCursor !== null && !alreadyLoaded ? snapshot.rows.length : undefined,
              );
      const queryRowsByPageId = new Map(
        snapshot.query.rows
          .filter((row) => row.page.pageId !== pageId)
          .map((row) => [row.page.pageId, row] as const),
      );
      if (admitsUpsert) {
        const projectedQueryRow = projectCoreDatabaseQueryRow(patch.sourceRow, {
          libraryId: snapshot.libraryId,
          dataSourceId: snapshot.query.dataSource.dataSourceId,
          properties: snapshot.query.properties,
        });
        const existingQueryRow = snapshot.query.rows.find((row) => row.page.pageId === pageId);
        queryRowsByPageId.set(
          pageId,
          manualDirection === null && existingQueryRow
            ? {
                ...projectedQueryRow,
                effectiveGroupKey: existingQueryRow.effectiveGroupKey,
                effectiveSubgroupKey: existingQueryRow.effectiveSubgroupKey,
                position: existingQueryRow.position,
              }
            : projectedQueryRow,
        );
      }
      return {
        ...snapshot,
        commitSeq: Math.max(snapshot.commitSeq, effect.coveredCommitSeq),
        projection: {
          scopeKey: effect.scope.canonical_key,
          schemaVersion: effect.scope.schema_version,
          revision: effect.resultRevision,
          coveredCommitSeq: effect.coveredCommitSeq,
          effectHash: effect.effectHash,
        },
        nextCursor: effect.requiresReadAtLeast ? null : snapshot.nextCursor,
        rows: nextRows,
        query: {
          ...snapshot.query,
          rows: nextRows.flatMap((row) => {
            const queryRow = queryRowsByPageId.get(row.page.id);
            return queryRow ? [queryRow] : [];
          }),
        },
      };
    };

    this.groupWindows = new Map(
      [...this.groupWindows].map(([scopeKey, state]) => [
        scopeKey,
        {
          ...state,
          snapshot: advanceWindow(state.snapshot, state.scope),
        },
      ]),
    );
    this.rebuildFromGroups();
    const nextAuthority = this.authority;
    if (!nextAuthority) {
      throw new Error("Database View projection lost its canonical window");
    }
    if (this.groupsSnapshot) {
      const nextGroups = this.groupsSnapshot.groups
        .map((group) =>
          group.groupKey === groupKey &&
          group.subgroupKey ===
            (patch.kind === "database_row_upsert"
              ? patch.effectiveSubgroupKey
              : patch.subgroupKey) &&
          patch.groupTotal !== null
            ? { ...group, totalRows: patch.groupTotal }
            : group,
        )
        .filter((group) => group.totalRows > 0);
      if (
        this.groupsSnapshot.grouped &&
        patch.groupTotal !== null &&
        patch.groupTotal > 0 &&
        !nextGroups.some(
          (group) =>
            group.groupKey === groupKey &&
            group.subgroupKey ===
              (patch.kind === "database_row_upsert"
                ? patch.effectiveSubgroupKey
                : patch.subgroupKey),
        )
      ) {
        nextGroups.push({
          groupKey,
          subgroupKey:
            patch.kind === "database_row_upsert" ? patch.effectiveSubgroupKey : patch.subgroupKey,
          totalRows: patch.groupTotal,
        });
      }
      this.groupsSnapshot = {
        ...this.groupsSnapshot,
        commitSeq: Math.max(this.groupsSnapshot.commitSeq, effect.coveredCommitSeq),
        projection: nextAuthority.projection,
        totalRows: patch.totalRows,
        groups: nextGroups,
      };
    }
    this.requireMinimumCursor({
      storeEpoch: authority.storeEpoch,
      commitSeq: effect.coveredCommitSeq,
    });
    this.lastFetchedAt = this.dependencies.now();
    this.stale = effect.requiresReadAtLeast;
    this.publish({ error: null });
  };

  private repairProjection = async (request: ProjectionRepairRequest): Promise<void> => {
    const current = this.projectionCoordinate();
    if (current && current.scopeKey !== request.scopeKey) {
      throw new Error("Projection repair targets another Database View scope");
    }
    const repaired = await this.refreshAtLeast({
      storeEpoch: request.storeEpoch,
      commitSeq: request.minimumCommitSeq,
    });
    if (!repaired) {
      throw new Error(this.state.error ?? "Database View projection repair failed");
    }
  };

  private buildGroupPagination(): ReadonlyMap<GroupWindowScopeKey, ColumnPaginationState> {
    const totals = new Map<GroupWindowScopeKey, number>();
    for (const group of this.groupsSnapshot?.groups ?? []) {
      totals.set(groupScopeKeyForPath(group.groupKey, group.subgroupKey), group.totalRows);
    }
    if (this.groupsSnapshot && !this.groupsSnapshot.grouped) {
      totals.set(UNGROUPED_SCOPE_KEY, this.groupsSnapshot.totalRows);
    }
    const pagination = new Map<GroupWindowScopeKey, ColumnPaginationState>();
    for (const [scopeKey, group] of this.groupWindows) {
      pagination.set(scopeKey, {
        scopeKey,
        loadedRows: group.snapshot.rows.length,
        totalRows: totals.get(scopeKey) ?? null,
        hasMore: group.snapshot.nextCursor !== null,
        loadingMore: group.loadingMore,
        error: group.inlineError,
      });
    }
    return pagination;
  }

  private publish(
    overrides: Partial<Pick<DatabaseViewWindowState, "loading" | "error">> = {},
  ): void {
    const groupPagination = this.buildGroupPagination();
    this.setState({
      ...this.state,
      databaseView: this.databaseView,
      canonicalReadGeneration: this.canonicalReadGeneration,
      rowsPreferencesOverride: this.basePreferencesOverride,
      groupPagination: groupPaginationEquals(this.state.groupPagination, groupPagination)
        ? this.state.groupPagination
        : groupPagination,
      ...overrides,
    });
  }

  private setState(next: DatabaseViewWindowState): void {
    const previous = this.state;
    if (
      previous.databaseView === next.databaseView &&
      previous.canonicalReadGeneration === next.canonicalReadGeneration &&
      previous.rowsPreferencesOverride === next.rowsPreferencesOverride &&
      previous.loading === next.loading &&
      previous.error === next.error &&
      previous.groupPagination === next.groupPagination
    ) {
      return;
    }

    this.state = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  private fenceProjectionAuthority = (
    cause: Extract<
      ProjectionInvalidationCause,
      {
        readonly kind: "checkpoint" | "reset";
      }
    >,
  ): void => {
    this.stale = true;
    this.projectionGeneration += 1;
    this.requiredRefreshGeneration += 1;
    if (cause.kind === "reset") {
      this.requiredMinimumStoreEpoch = cause.stream.storeEpoch;
      this.requiredMinimumCommitSeq = cause.stream.commitSeq;
    } else {
      this.requireMinimumCursor(cause.stream);
    }
    this.authority = null;
    this.databaseView = null;
    this.groupWindows.clear();
    this.groupsSnapshot = null;
    // The registry has already fenced the paired causal runtime. Disposing it
    // here would orphan the still-live registration and drop every later
    // projection effect.
    this.publish({ loading: true, error: null });
  };

  private refreshFromProjection = async (cause: ProjectionInvalidationCause): Promise<void> => {
    this.stale = true;
    if (this.listeners.size === 0) return;
    const refreshed = await this.fetch(cause.stream);
    if (!refreshed) {
      throw new Error(this.state.error ?? "Database View projection refresh failed");
    }
  };

  private invalidateRetainedProjection = async (
    cause: ProjectionInvalidationCause,
  ): Promise<void> => {
    if (this.listeners.size > 0) return;
    // Keep the last content: a View opened again shows it at once, with this
    // window's own edits on top, while the read it starts replaces it.
    this.stale = true;
    this.requireMinimumCursor(cause.stream);
  };

  private ensureProjectionSubscription(mode: "active" | "retained" = "active"): void {
    if (
      mode === "active"
        ? this.releaseActiveProjectionInvalidation
        : this.releaseRetainedProjectionInvalidation
    )
      return;
    const authority = this.authority;
    const registry = this.dependencies.getProjectionInvalidationRegistry();
    if (!authority || !registry) return;
    const causalRuntime = mode === "active" ? this.ensureCausalProjectionRuntime() : null;
    // Releasing a registration cannot cancel a callback that the registry has
    // already selected for delivery. Fence every callback to the presentation
    // coordinate that created it so a late predecessor cannot clear its successor.
    const presentationGeneration = this.presentationGeneration;
    const isCurrentPresentation = () => presentationGeneration === this.presentationGeneration;
    const release = registry.register({
      scope: {
        kind: "project",
        libraryId: authority.libraryId,
        projectId: this.projectId,
      },
      consumerKey: JSON.stringify(["database-view", this.projectId, this.databaseViewId]),
      ...(causalRuntime ? { causalRuntime } : {}),
      projectionEffects: causalRuntime ? "ignore" : "match",
      getDependencies: () => {
        if (!isCurrentPresentation()) return {};
        const current = this.authority;
        return {
          databaseIds: current ? [current.databaseId] : [],
          dataSourceIds: current ? [current.dataSourceId] : [],
          viewIds: current ? [current.viewId] : [],
          pageIds: current?.rows.map((row) => row.page.id) ?? [],
        };
      },
      getCursor: () => {
        if (!isCurrentPresentation()) return null;
        const current = this.authority;
        return current
          ? {
              storeEpoch: current.storeEpoch,
              commitSeq: current.projection.coveredCommitSeq,
            }
          : null;
      },
      fence: (cause) => {
        if (!isCurrentPresentation()) return;
        this.fenceProjectionAuthority(cause);
      },
      invalidate: (cause) => {
        if (!isCurrentPresentation()) return;
        return causalRuntime
          ? this.refreshFromProjection(cause)
          : this.invalidateRetainedProjection(cause);
      },
    });
    if (mode === "active") {
      this.releaseActiveProjectionInvalidation = release;
      this.releaseRetainedProjectionInvalidation?.();
      this.releaseRetainedProjectionInvalidation = null;
      return;
    }
    this.releaseRetainedProjectionInvalidation = release;
    this.releaseActiveProjectionInvalidation?.();
    this.releaseActiveProjectionInvalidation = null;
    this.disposeCausalProjectionRuntime();
  }

  private releaseProjectionSubscriptions(): void {
    this.releaseActiveProjectionInvalidation?.();
    this.releaseRetainedProjectionInvalidation?.();
    this.releaseActiveProjectionInvalidation = null;
    this.releaseRetainedProjectionInvalidation = null;
    this.disposeCausalProjectionRuntime();
  }
}

class DatabaseViewWindowStoreRegistry {
  private readonly stores = new Map<
    string,
    {
      readonly store: DatabaseViewWindowStore;
      lastAccess: number;
    }
  >();

  private accessSequence = 0;

  constructor(private readonly dependencies: DatabaseViewWindowStoreDependencies) {}

  getStore(projectId: string, databaseViewId: string): DatabaseViewWindowStore {
    const key = JSON.stringify([rendererSpaceId(), projectId, databaseViewId]);
    const existing = this.stores.get(key);
    if (existing) {
      this.touch(existing);
      return existing.store;
    }

    const store = new DatabaseViewWindowStore(
      projectId,
      databaseViewId,
      this.dependencies,
      () => {
        const entry = this.stores.get(key);
        if (entry) this.touch(entry);
      },
      () => this.pruneInactiveStores(),
    );
    const entry = { store, lastAccess: 0 };
    this.touch(entry);
    this.stores.set(key, entry);
    return store;
  }

  private touch(entry: { lastAccess: number }): void {
    this.accessSequence += 1;
    entry.lastAccess = this.accessSequence;
  }

  private pruneInactiveStores(): void {
    if (this.stores.size <= MAX_RETAINED_STORES) return;
    const candidates = [...this.stores.entries()]
      .filter(([, entry]) => !entry.store.isActive())
      .sort(([, left], [, right]) => left.lastAccess - right.lastAccess);
    for (const [key, entry] of candidates) {
      if (this.stores.size <= MAX_RETAINED_STORES) return;
      if (!entry.store.disposeIfInactive()) continue;
      this.stores.delete(key);
    }
  }
}

export function createDatabaseViewWindowStoreRegistry(
  dependencies: Partial<DatabaseViewWindowStoreDependencies> = {},
): DatabaseViewWindowStoreRegistry {
  return new DatabaseViewWindowStoreRegistry({ ...defaultDependencies, ...dependencies });
}

const sharedRegistry = createDatabaseViewWindowStoreRegistry();

export function getDatabaseViewWindowStore(
  projectId: string,
  databaseViewId: string,
): DatabaseViewWindowStore {
  return sharedRegistry.getStore(projectId, databaseViewId);
}

/** Reads a View ahead of its first use, unless its rows are still fresh. */
export function ensureFreshDatabaseView(projectId: string, databaseViewId: string): Promise<void> {
  return getDatabaseViewWindowStore(projectId, databaseViewId).ensureFresh();
}
