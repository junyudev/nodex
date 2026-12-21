import { getIntl } from "@/lib/i18n";
import type { ProjectionCursor } from "../../../../shared/projection-stream";
import {
  databasePromotionReadIdentity,
  type DatabasePromotionReadEvidence,
} from "@/lib/database-promotion-read-evidence";
import { useEffect, useSyncExternalStore } from "react";
import { ReceiptFencedOptimisticJournal } from "@/lib/receipt-fenced-optimistic-journal";
import {
  classifyDatabasePresentationFailure,
  databaseOperationsRequirePlacementFence,
  databasePresentationFailure,
} from "@/lib/database-view-presentation";
import { commitDatabaseViewOperations } from "@/lib/database-view-row-mutations";
import { DatabaseOwnRevisionChain } from "@/lib/database-own-revision-chain";
import {
  canPresentDatabaseValueIntent,
  databaseValueIntentPostImage,
  parseDatabaseOperationIntents,
} from "@/lib/database-view-operation-projection";
import {
  applyDatabaseListValueEcho,
  applyOptimisticDatabaseListDrop,
  type DatabaseListProjectionRow,
  type DatabaseListValueEcho,
  type DatabaseListValueEchoContext,
} from "./database-list-model";
import { databaseListProjectionReflectsMove } from "./database-list-drag-model";
import { databaseListRowsCoverMoveReceipt } from "./database-list-receipt-proof";

import { CoreApiError, readDatabaseListWindow, readLibraryDatabaseListWindow } from "@/lib/api";
import type { DatabaseViewRenderModel } from "@/lib/database-view-render-model";
import type {
  DatabaseViewPreferencesOverride,
  EffectiveDatabaseView,
} from "../../../../shared/database-kernel";
import { databaseViewGesturePreferencesOverride } from "../../../../shared/database-view-presentation";
import type {
  DatabaseListProjectionRowSnapshot,
  DatabaseListWindowInput,
  DatabaseListWindowSnapshot,
} from "../../../../shared/database-views";

const DATABASE_LIST_WINDOW_SIZE = 200;
const MAX_RETAINED_LIST_WINDOW_STORES = 64;

type AnyDatabaseListWindowSnapshot = DatabaseListWindowSnapshot<string | null>;

export interface DatabaseListWindowState {
  readonly search?: AnyDatabaseListWindowSnapshot["search"];
  readonly boundedRead?: DatabasePromotionReadEvidence;
  readonly active: boolean;
  readonly storeEpoch: string | null;
  readonly commitSeq: number;
  readonly projection: AnyDatabaseListWindowSnapshot["projection"] | null;
  readonly rows: readonly DatabaseListProjectionRowSnapshot[];
  readonly groups: AnyDatabaseListWindowSnapshot["groups"];
  readonly totalProjectionRowCount: number;
  readonly totalOccurrenceCount: number;
  readonly totalModelCount: number;
  readonly nextCursor: string | null;
  readonly isComplete: boolean;
  /** True for both the first read and a stale-while-revalidate replacement. */
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
}

const EMPTY_WINDOW_STATE: DatabaseListWindowState = Object.freeze({
  active: false,
  storeEpoch: null,
  commitSeq: 0,
  projection: null,
  rows: [],
  groups: [],
  totalProjectionRowCount: 0,
  totalOccurrenceCount: 0,
  totalModelCount: 0,
  nextCursor: null,
  isComplete: false,
  loading: false,
  loadingMore: false,
  error: null,
});

/** Freeze the complete List presentation at the start of a gesture. */
export const databaseListPreferencesOverride = (
  effective: EffectiveDatabaseView,
): DatabaseViewPreferencesOverride => databaseViewGesturePreferencesOverride(effective);

const projectionIdentity = (snapshot: AnyDatabaseListWindowSnapshot): string =>
  JSON.stringify({
    storeEpoch: snapshot.storeEpoch,
    commitSeq: snapshot.commitSeq,
    projection: snapshot.projection,
    searchKey: snapshot.search?.result_key,
    viewId: snapshot.viewId,
    dataSourceId: snapshot.dataSourceId,
  });

const stateFromFirstWindow = (
  snapshot: AnyDatabaseListWindowSnapshot,
): DatabaseListWindowState => ({
  active: true,
  search: snapshot.search,
  storeEpoch: snapshot.storeEpoch,
  commitSeq: snapshot.commitSeq,
  projection: snapshot.projection,
  rows: snapshot.rows,
  groups: snapshot.groups,
  totalProjectionRowCount: snapshot.totalProjectionRowCount,
  totalOccurrenceCount: snapshot.totalOccurrenceCount,
  totalModelCount: snapshot.totalModelCount,
  nextCursor: snapshot.nextCursor,
  isComplete: snapshot.isComplete,
  loading: false,
  loadingMore: false,
  error: null,
});

export type DatabaseListWindowMergeResult =
  | { readonly kind: "merged"; readonly state: DatabaseListWindowState }
  | { readonly kind: "restart" };

export const mergeDatabaseListWindow = (
  current: DatabaseListWindowState,
  currentSnapshot: AnyDatabaseListWindowSnapshot,
  next: AnyDatabaseListWindowSnapshot,
): DatabaseListWindowMergeResult => {
  if (
    projectionIdentity(currentSnapshot) !== projectionIdentity(next) ||
    next.windowStart !== current.rows.length
  ) {
    return { kind: "restart" };
  }
  const occurrenceKeys = new Set(current.rows.map((row) => row.occurrenceKey));
  if (next.rows.some((row) => occurrenceKeys.has(row.occurrenceKey))) {
    return { kind: "restart" };
  }
  return {
    kind: "merged",
    state: {
      active: true,
      search: next.search,
      storeEpoch: next.storeEpoch,
      commitSeq: next.commitSeq,
      projection: next.projection,
      rows: [...current.rows, ...next.rows],
      ...(current.boundedRead
        ? {
            boundedRead: {
              ...current.boundedRead,
              windowKey: `through:${next.windowEnd}`,
              commitSeq: Math.min(current.boundedRead.commitSeq, next.commitSeq),
              pageIds: [
                ...current.boundedRead.pageIds,
                ...next.rows.flatMap((row) => (row.kind === "page" ? [row.row.page.pageId] : [])),
              ],
            },
          }
        : {}),
      groups: next.groups,
      totalProjectionRowCount: next.totalProjectionRowCount,
      totalOccurrenceCount: next.totalOccurrenceCount,
      totalModelCount: next.totalModelCount,
      nextCursor: next.nextCursor,
      isComplete: next.isComplete,
      loading: false,
      loadingMore: false,
      error: null,
    },
  };
};

interface DatabaseListWindowRequest {
  readonly routingContext: DatabaseViewRenderModel["routingContext"];
  readonly input: DatabaseListWindowInput & { readonly databaseViewId: string };
}

interface DatabaseListResourceIdentity {
  readonly libraryId: string;
  readonly databaseId: string;
  readonly dataSourceId: string;
  readonly viewId: string;
  readonly storeEpoch: string;
}

interface DatabaseListWindowDescriptor {
  readonly readIdentity: string;
  readonly identity: string;
  readonly presentationIdentity: string;
  readonly commitSeq: number;
  readonly request: DatabaseListWindowRequest;
  readonly resource: DatabaseListResourceIdentity;
}

const descriptorFor = (
  model: DatabaseViewRenderModel,
  effective: EffectiveDatabaseView,
  searchQuery: string,
): DatabaseListWindowDescriptor => {
  const request = {
    routingContext: model.routingContext,
    input: {
      databaseViewId: model.databaseViewId,
      first: DATABASE_LIST_WINDOW_SIZE,
      ...(searchQuery ? { searchQuery } : {}),
      preferencesOverride: databaseListPreferencesOverride(effective),
      minimumCommitCursor: {
        storeEpoch: model.storeEpoch,
        commitSeq: model.commitSeq,
      },
    },
  } satisfies DatabaseListWindowRequest;
  const presentationIdentity = JSON.stringify({
    routingContext: request.routingContext,
    databaseViewId: request.input.databaseViewId,
    preferencesOverride: request.input.preferencesOverride,
    searchQuery,
  });
  return {
    identity: JSON.stringify(request),
    readIdentity: searchQuery
      ? JSON.stringify([databasePromotionReadIdentity(model, effective), searchQuery])
      : databasePromotionReadIdentity(model, effective),
    presentationIdentity,
    commitSeq: model.commitSeq,
    request,
    resource: {
      libraryId: model.libraryId,
      databaseId: model.databaseId,
      dataSourceId: model.dataSourceId,
      viewId: model.databaseViewId,
      storeEpoch: model.storeEpoch,
    },
  };
};

const readWindow = async (
  request: DatabaseListWindowRequest,
): Promise<AnyDatabaseListWindowSnapshot> => {
  if (request.routingContext.kind === "project") {
    return await readDatabaseListWindow(request.routingContext.projectId, request.input);
  }
  return await readLibraryDatabaseListWindow(request.input);
};

const assertWindowIdentity = (
  expected: DatabaseListResourceIdentity,
  snapshot: AnyDatabaseListWindowSnapshot,
): void => {
  if (
    snapshot.libraryId !== expected.libraryId ||
    snapshot.databaseId !== expected.databaseId ||
    snapshot.dataSourceId !== expected.dataSourceId ||
    snapshot.viewId !== expected.viewId ||
    snapshot.storeEpoch !== expected.storeEpoch
  ) {
    throw new Error("Database List window returned mismatched resource identity");
  }
};

type ListWindowListener = () => void;

export interface DatabaseListMovePresentation {
  readonly occurrenceKeys: ReadonlySet<string>;
  readonly rootPageIds: readonly string[];
  readonly targetOccurrenceKey: string;
  readonly position: "before" | "after" | "nest" | "root";
  readonly groupKey: string | null;
  readonly subgroupKey: string | null;
}

/** How one List mutation presents before Core's covering read. */
export interface DatabaseListMutationPresentation {
  readonly move?: DatabaseListMovePresentation;
  readonly values?: DatabaseListValueEchoContext;
}

interface DatabaseListPresentationModel {
  readonly rows: readonly DatabaseListProjectionRow[];
  readonly authorityRows: readonly DatabaseListProjectionRow[];
  readonly receiptRows: readonly DatabaseListProjectionRowSnapshot[];
}

/** Value edits a List can echo by itself; any edit that needs Core echoes none. */
const listValueEchoes = (
  operations: Parameters<typeof commitDatabaseViewOperations>[0]["operations"],
  context: DatabaseListValueEchoContext,
  dataSourceId: string | undefined,
): readonly DatabaseListValueEcho[] => {
  const { values, supported } = parseDatabaseOperationIntents(operations);
  const presentable = values.every(
    (intent) =>
      intent.dataSourceId === dataSourceId &&
      canPresentDatabaseValueIntent(
        context.properties.find((property) => property.propertyId === intent.propertyId),
        intent,
        intent.propertyId === context.groupPropertyId ||
          intent.propertyId === context.subgroupPropertyId,
      ),
  );
  if (!supported || !presentable) return [];
  return values.map((intent) => ({
    pageId: intent.pageId,
    propertyId: intent.propertyId,
    next: (current) => databaseValueIntentPostImage(intent, current),
  }));
};

export interface DatabaseListWindowStoreDependencies {
  readonly readWindow: (
    request: DatabaseListWindowRequest,
  ) => Promise<AnyDatabaseListWindowSnapshot>;
}

export class DatabaseListWindowStore {
  private presentationRevision = 0;
  getPresentationRevision = (): number => this.presentationRevision;
  private canonicalReadGeneration = 0;
  private readonly journal = new ReceiptFencedOptimisticJournal<DatabaseListPresentationModel>({
    onChange: () => {
      this.presentationRevision += 1;
      this.publish({ ...this.state });
    },
  });

  private readonly revisions = new DatabaseOwnRevisionChain((dataSourceId, pageId) => {
    if (dataSourceId !== this.descriptor?.resource.dataSourceId) return undefined;
    for (const snapshot of this.state.rows)
      if (snapshot.kind === "page" && snapshot.row.page.pageId === pageId)
        return snapshot.row.membership.membershipId;
    return undefined;
  });

  getActivity = () => this.journal.getActivity();
  markRendered = (token: number): void => this.journal.markRendered(token);
  discard = (operationId: string): void => {
    this.journal.discard(operationId);
  };
  hasPendingPresentation = (): boolean => this.journal.hasWork();
  hasPendingPlacement = (): boolean =>
    this.journal.hasMatchingConflict((keys) => keys.includes("database:placement"));
  projectRows = (
    rows: readonly DatabaseListProjectionRow[],
    authorityRows = rows,
    receiptRows: readonly DatabaseListProjectionRowSnapshot[] = [],
  ) => {
    const projected = this.journal.project(
      { rows, authorityRows, receiptRows },
      this.state.storeEpoch
        ? { storeEpoch: this.state.storeEpoch, commitSeq: this.state.commitSeq }
        : null,
      this.state.active && !this.state.loading,
    );
    return {
      model: projected.model.rows,
      receiptRows: projected.model.receiptRows,
      renderToken: projected.renderToken,
    };
  };

  submitMutation = async (
    request: Parameters<typeof commitDatabaseViewOperations>[0],
    transport: typeof commitDatabaseViewOperations = commitDatabaseViewOperations,
    presentation: DatabaseListMutationPresentation = {},
  ): ReturnType<typeof commitDatabaseViewOperations> => {
    if (this.listeners.size === 0) return transport(request);
    const sent = {
      ...request,
      operations: this.revisions.rebase(request.operationId, request.operations),
    };
    const preview = presentation.move;
    const echoes =
      !preview && presentation.values
        ? listValueEchoes(
            sent.operations,
            presentation.values,
            this.descriptor?.resource.dataSourceId,
          )
        : [];
    const echoContext = presentation.values;
    const apply = (model: DatabaseListPresentationModel): DatabaseListPresentationModel => {
      if (preview)
        return {
          ...model,
          rows: applyOptimisticDatabaseListDrop({ ...preview, rows: model.rows }),
        };
      if (echoes.length === 0 || !echoContext) return model;
      const echoed = applyDatabaseListValueEcho({
        rows: model.rows,
        receiptRows: model.receiptRows,
        echoes,
        context: echoContext,
      });
      return echoed.rows === model.rows && echoed.receiptRows === model.receiptRows
        ? model
        : { ...model, ...echoed };
    };
    const placement = databaseOperationsRequirePlacementFence(sent.operations);
    let pendingReadFloor = Infinity;
    const result = await this.journal.run({
      operationIdentity: request.operationId,
      conflictKeys: [
        ...(preview?.rootPageIds.map((id) => `page:${id}:position`) ?? []),
        ...echoes.map((echo) => `value:${echo.pageId}:${echo.propertyId}`),
        ...(placement ? ["database:placement"] : []),
      ],
      apply,
      presented:
        preview !== undefined ||
        apply({ rows: [], authorityRows: [], receiptRows: this.state.rows }).receiptRows !==
          this.state.rows,
      runRemote: () => transport(sent),
      getCommitCursor: (receipt) => {
        this.revisions.acknowledge(request.operationId, sent.operations, receipt);
        pendingReadFloor = this.canonicalReadGeneration + 1;
        return receipt && { storeEpoch: receipt.storeEpoch, commitSeq: receipt.commitSeq };
      },
      isCommitMaterialized: (model, receipt) => {
        if (!preview)
          return (
            this.canonicalReadGeneration >= pendingReadFloor &&
            model.receiptRows === this.state.rows
          );
        if (
          receipt &&
          this.descriptor &&
          databaseListRowsCoverMoveReceipt({
            viewId: this.descriptor.resource.viewId,
            rows: model.receiptRows,
            receipt,
          })
        )
          return true;
        const outcome = receipt?.operationOutcomes.find(
          (item) => item.kind === "list_occurrence_move",
        );
        return (
          outcome?.kind === "list_occurrence_move" &&
          databaseListProjectionReflectsMove({
            rows: model.authorityRows,
            moveRootPageIds: [...outcome.moveRootPageIds],
            normalizedTarget: outcome.normalizedTarget,
            complete: this.state.isComplete,
          })
        );
      },
      classifyFailure: classifyDatabasePresentationFailure,
      remoteLane: placement ? "database-list:position" : undefined,
      refresh: async (cursor) => {
        if (!cursor) return true;
        const descriptor = this.descriptor;
        if (!descriptor || (cursor && cursor.storeEpoch !== descriptor.resource.storeEpoch))
          return false;
        const readGeneration = this.canonicalReadGeneration;
        if (cursor)
          this.descriptor = {
            ...descriptor,
            request: {
              ...descriptor.request,
              input: {
                ...descriptor.request.input,
                minimumCommitCursor: {
                  ...cursor,
                  commitSeq: Math.max(
                    cursor.commitSeq,
                    descriptor.request.input.minimumCommitCursor?.commitSeq ?? 0,
                  ),
                },
              },
            },
          };
        const state = await this.refresh();
        return (
          state.active &&
          !state.loading &&
          state.error === null &&
          state.storeEpoch === cursor.storeEpoch &&
          state.commitSeq >= cursor.commitSeq &&
          this.canonicalReadGeneration > readGeneration
        );
      },
    });
    if (!result.ok) {
      if (result.outcome === "rejected") this.revisions.reject(request.operationId);
      throw databasePresentationFailure(result.error, result.outcome);
    }
    if (result.result === null && request.operationId) this.discard(request.operationId);
    return result.result ?? null;
  };
  private readonly listeners = new Set<ListWindowListener>();

  private state = EMPTY_WINDOW_STATE;

  private descriptor: DatabaseListWindowDescriptor | null = null;

  private acceptedRequestIdentity: string | null = null;

  private firstSnapshot: AnyDatabaseListWindowSnapshot | null = null;

  private generation = 0;

  private inFlightContinuation = false;

  private firstWindowRequested = false;

  private preserveRowsForNextFirstWindow = false;

  private firstWindowDrain: Promise<void> | null = null;

  constructor(
    private readonly dependencies: DatabaseListWindowStoreDependencies,
    private readonly onAccess: () => void,
    private readonly onInactive: () => void,
  ) {}

  getSnapshot = (): DatabaseListWindowState => this.state;

  subscribe = (listener: ListWindowListener): (() => void) => {
    this.onAccess();
    this.listeners.add(listener);
    if (
      this.listeners.size === 1 &&
      this.descriptor &&
      this.acceptedRequestIdentity !== this.descriptor.identity
    ) {
      this.requestFirstWindow(this.state.active);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.journal.revoke("authority_revoked");
        this.revisions.clear();
        this.onInactive();
      }
    };
  };

  isActive(): boolean {
    return this.listeners.size > 0;
  }

  dispose(): void {
    this.journal.revoke("authority_revoked");
    this.revisions.clear();
    this.generation += 1;
    this.firstWindowRequested = false;
    this.listeners.clear();
  }

  setRequest(
    model: DatabaseViewRenderModel,
    effective: EffectiveDatabaseView,
    searchQuery = "",
  ): void {
    if (model.boundedRead == null) {
      this.clearUnavailableAuthority();
      return;
    }
    const descriptor = descriptorFor(model, effective, searchQuery);
    if (descriptor.identity === this.descriptor?.identity) return;
    if (
      this.descriptor &&
      descriptor.resource.storeEpoch === this.descriptor.resource.storeEpoch &&
      descriptor.presentationIdentity === this.descriptor.presentationIdentity &&
      descriptor.commitSeq < this.descriptor.commitSeq
    ) {
      return;
    }
    const storeEpochChanged =
      this.descriptor !== null &&
      descriptor.resource.storeEpoch !== this.descriptor.resource.storeEpoch;
    if (this.descriptor && descriptor.presentationIdentity !== this.descriptor.presentationIdentity)
      this.journal.revoke("authority_revoked");
    if (storeEpochChanged) {
      this.journal.revoke("store_reset");
      this.revisions.clear();
    }
    this.descriptor = descriptor;
    if (storeEpochChanged) {
      this.acceptedRequestIdentity = null;
      this.firstSnapshot = null;
      if (!this.isActive()) this.publish(EMPTY_WINDOW_STATE);
    }
    if (this.isActive()) {
      this.requestFirstWindow(!storeEpochChanged && this.state.active);
    }
  }

  loadMore = (): void => {
    const current = this.state;
    const descriptor = this.descriptor;
    const firstSnapshot = this.firstSnapshot;
    if (
      !descriptor ||
      this.acceptedRequestIdentity !== descriptor.identity ||
      !current.active ||
      current.isComplete ||
      !current.nextCursor ||
      !firstSnapshot ||
      this.inFlightContinuation
    ) {
      return;
    }

    const generation = this.generation;
    const after = current.nextCursor;
    this.inFlightContinuation = true;
    this.publish({ ...current, loadingMore: true, error: null });
    void (async () => {
      try {
        const nextWindow = await this.dependencies.readWindow({
          ...descriptor.request,
          input: {
            ...descriptor.request.input,
            after,
          },
        });
        if (generation !== this.generation) return;
        assertWindowIdentity(descriptor.resource, nextWindow);
        const merged = mergeDatabaseListWindow(this.state, firstSnapshot, nextWindow);
        if (merged.kind === "restart") {
          this.requestFirstWindow(true);
          return;
        }
        this.publish(merged.state);
      } catch (cause) {
        if (generation !== this.generation) return;
        if (cause instanceof CoreApiError && cause.isCursorRejection({ requestHadCursor: true })) {
          this.requestFirstWindow(true);
          return;
        }
        this.publish({
          ...this.state,
          loadingMore: false,
          error: getIntl().formatMessage({
            id: "database.useDatabaseListWindow.loadNextWindowFailed",
            defaultMessage: "Couldn’t load the next List window.",
          }),
        });
      } finally {
        if (generation === this.generation) this.inFlightContinuation = false;
      }
    })();
  };

  retry = (): void => {
    const descriptor = this.descriptor;
    if (!descriptor) return;
    if (
      this.acceptedRequestIdentity === descriptor.identity &&
      this.state.active &&
      this.state.nextCursor
    ) {
      this.loadMore();
      return;
    }
    this.requestFirstWindow(this.state.active);
  };

  /** Forces a first-window revalidation and resolves with the accepted state. */
  refresh = async (minimum?: ProjectionCursor): Promise<DatabaseListWindowState> => {
    if (!this.descriptor) return this.state;
    if (minimum && minimum.storeEpoch !== this.descriptor.resource.storeEpoch) return this.state;
    if (minimum)
      this.descriptor = {
        ...this.descriptor,
        request: {
          ...this.descriptor.request,
          input: {
            ...this.descriptor.request.input,
            minimumCommitCursor: {
              ...minimum,
              commitSeq: Math.max(
                minimum.commitSeq,
                this.descriptor.request.input.minimumCommitCursor?.commitSeq ?? 0,
              ),
            },
          },
        },
      };
    this.requestFirstWindow(this.state.active);
    await this.firstWindowDrain;
    return this.state;
  };

  private clearUnavailableAuthority(): void {
    if (this.descriptor === null && this.state === EMPTY_WINDOW_STATE) return;
    this.journal.revoke("authority_revoked");
    this.revisions.clear();
    this.generation += 1;
    this.descriptor = null;
    this.acceptedRequestIdentity = null;
    this.firstSnapshot = null;
    this.inFlightContinuation = false;
    this.firstWindowRequested = false;
    this.preserveRowsForNextFirstWindow = false;
    this.publish(EMPTY_WINDOW_STATE);
  }

  private requestFirstWindow(preserveRows: boolean): void {
    if (!this.descriptor) return;
    this.generation += 1;
    this.inFlightContinuation = false;
    this.firstWindowRequested = true;
    this.preserveRowsForNextFirstWindow ||= preserveRows;
    this.publish(
      preserveRows && this.state.active
        ? { ...this.state, loading: true, loadingMore: false, error: null }
        : { ...EMPTY_WINDOW_STATE, loading: true },
    );

    if (this.firstWindowDrain) return;
    this.startFirstWindowDrain();
  }

  private startFirstWindowDrain(): void {
    if (this.firstWindowDrain || !this.firstWindowRequested) return;
    this.firstWindowDrain = this.drainFirstWindows().finally(() => {
      this.firstWindowDrain = null;
      if (this.firstWindowRequested) this.startFirstWindowDrain();
    });
  }

  private async drainFirstWindows(): Promise<void> {
    while (this.firstWindowRequested) {
      const descriptor = this.descriptor;
      if (!descriptor) return;
      const generation = this.generation;
      const preserveRows = this.preserveRowsForNextFirstWindow;
      this.firstWindowRequested = false;
      this.preserveRowsForNextFirstWindow = false;

      try {
        const snapshot = await this.dependencies.readWindow(descriptor.request);
        if (generation !== this.generation || descriptor.identity !== this.descriptor?.identity) {
          continue;
        }
        assertWindowIdentity(descriptor.resource, snapshot);
        if (snapshot.windowStart !== 0) {
          throw new Error("Database List first window did not start at zero");
        }
        this.firstSnapshot = snapshot;
        this.acceptedRequestIdentity = descriptor.identity;
        this.canonicalReadGeneration += 1;
        this.publish({
          ...stateFromFirstWindow(snapshot),
          boundedRead: {
            identity: descriptor.readIdentity,
            windowKey: `first:${descriptor.request.input.first}`,
            storeEpoch: snapshot.storeEpoch,
            commitSeq: snapshot.commitSeq,
            scopeKey: snapshot.projection.scopeKey,
            pageIds: snapshot.rows.flatMap((row) =>
              row.kind === "page" ? [row.row.page.pageId] : [],
            ),
          },
        });
      } catch {
        if (generation !== this.generation || descriptor.identity !== this.descriptor?.identity) {
          continue;
        }
        this.publish({
          ...(preserveRows && this.state.active ? this.state : EMPTY_WINDOW_STATE),
          loading: false,
          loadingMore: false,
          error: getIntl().formatMessage({
            id: "database.useDatabaseListWindow.loadAuthoritativeWindowFailed",
            defaultMessage: "Couldn’t load the authoritative List window.",
          }),
        });
      }
    }
  }

  private publish(state: DatabaseListWindowState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

const storeIdentityFor = (model: DatabaseViewRenderModel, surfaceId?: string): string =>
  JSON.stringify([
    model.routingContext,
    model.libraryId,
    model.databaseId,
    model.dataSourceId,
    model.databaseViewId,
    surfaceId,
  ]);

export class DatabaseListWindowStoreRegistry {
  private readonly stores = new Map<
    string,
    {
      readonly store: DatabaseListWindowStore;
      lastAccess: number;
    }
  >();

  private accessSequence = 0;

  constructor(private readonly dependencies: DatabaseListWindowStoreDependencies) {}

  getStore(model: DatabaseViewRenderModel, surfaceId?: string): DatabaseListWindowStore {
    const key = storeIdentityFor(model, surfaceId);
    const existing = this.stores.get(key);
    if (existing) {
      this.touch(existing);
      return existing.store;
    }
    const store = new DatabaseListWindowStore(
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
    this.pruneInactiveStores();
    return store;
  }

  reset(): void {
    for (const { store } of this.stores.values()) store.dispose();
    this.stores.clear();
  }

  private touch(entry: { lastAccess: number }): void {
    this.accessSequence += 1;
    entry.lastAccess = this.accessSequence;
  }

  private pruneInactiveStores(): void {
    if (this.stores.size <= MAX_RETAINED_LIST_WINDOW_STORES) return;
    const candidates = [...this.stores.entries()]
      .filter(([, entry]) => !entry.store.isActive() && !entry.store.hasPendingPresentation())
      .sort(([, left], [, right]) => left.lastAccess - right.lastAccess);
    for (const [key, entry] of candidates) {
      if (this.stores.size <= MAX_RETAINED_LIST_WINDOW_STORES) return;
      entry.store.dispose();
      this.stores.delete(key);
    }
  }
}

export const createDatabaseListWindowStoreRegistry = (
  dependencies: Partial<DatabaseListWindowStoreDependencies> = {},
): DatabaseListWindowStoreRegistry =>
  new DatabaseListWindowStoreRegistry({
    readWindow,
    ...dependencies,
  });

const sharedListWindowRegistry = createDatabaseListWindowStoreRegistry();

export interface UseDatabaseListWindowResult extends DatabaseListWindowState {
  readonly presentationOwner: DatabaseListWindowStore;
  readonly presentationRevision: number;
  readonly loadMore: () => void;
  readonly retry: () => void;
  readonly refresh: (minimum?: ProjectionCursor) => Promise<DatabaseListWindowState>;
}

/** Keep the journal revision in the same observation as the subscribed window state. */
const observeListWindow = (
  store: DatabaseListWindowStore,
  state: DatabaseListWindowState,
): UseDatabaseListWindowResult => {
  return {
    ...state,
    presentationOwner: store,
    presentationRevision: store.getPresentationRevision(),
    loadMore: store.loadMore,
    retry: store.retry,
    refresh: store.refresh,
  };
};

export const useDatabaseListWindow = (input: {
  readonly model: DatabaseViewRenderModel;
  readonly effective: EffectiveDatabaseView;
  readonly searchQuery: string;
  readonly surfaceId?: string;
}): UseDatabaseListWindowResult => {
  const { model, effective, searchQuery, surfaceId } = input;
  // The registry owns stable resource identity; request revisions update that same store.
  const store = sharedListWindowRegistry.getStore(model, surfaceId);
  useEffect(() => {
    store.setRequest(model, effective, searchQuery);
  }, [effective, model, searchQuery, store]);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return observeListWindow(store, state);
};

export const resetDatabaseListWindowStoresForTests = (): void => {
  sharedListWindowRegistry.reset();
};
