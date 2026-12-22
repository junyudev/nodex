import { getIntl } from "@/lib/i18n";
import type { ProjectionCursor } from "../../../../shared/projection-stream";
import {
  databasePromotionReadIdentity,
  type DatabasePromotionReadEvidence,
} from "@/lib/database-promotion-read-evidence";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { ReceiptFencedOptimisticJournal } from "@/lib/receipt-fenced-optimistic-journal";
import {
  coversLocalDatabaseEdit,
  localDatabaseEdits,
  type LocalDatabaseChange,
  type LocalDatabaseEdit,
  type LocalDatabaseEditObserver,
  type LocalDatabaseEditParticipant,
  type LocalDatabaseEditReceipt,
  type LocalDatabaseEdits,
  type LocalDatabaseEditSubmission,
} from "@/lib/local-database-edits";
import { DatabaseViewMutationError } from "@/lib/database-view-row-mutations";
import { provisionalDatabasePageRow } from "@/lib/provisional-database-page";
import {
  canPresentDatabaseValueIntent,
  databaseIntentKeys,
  databasePresenceConflictKey,
  databaseValueIntentPostImage,
  parseDatabaseOperationIntents,
} from "@/lib/database-view-operation-projection";
import {
  applyDatabaseListPageCreation,
  applyDatabaseListPageRemoval,
  applyDatabaseListPositionPreview,
  applyDatabaseListValueEcho,
  applyOptimisticDatabaseListDrop,
  databaseListOccurrenceKey,
  type DatabaseListProjectionRow,
  type DatabaseListValueEcho,
  type DatabaseListValueEchoContext,
} from "./database-list-model";

import { CoreApiError, readDatabaseListWindow, readLibraryDatabaseListWindow } from "@/lib/api";
import type { DatabaseViewRenderModel } from "@/lib/database-view-render-model";
import type { DatabaseApplyOperationV2 } from "../../../../shared/database-module-v2";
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
  /** The settings the rows were read with. They stay on screen while newer ones load. */
  readonly arrangedFor?: EffectiveDatabaseView;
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
      arrangedFor: current.arrangedFor,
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
  readonly effective: EffectiveDatabaseView;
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
    effective,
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

interface DatabaseListPresentationModel {
  readonly rows: readonly DatabaseListProjectionRow[];
  readonly receiptRows: readonly DatabaseListProjectionRowSnapshot[];
}

interface DatabaseListPreview {
  readonly conflictKeys: readonly string[];
  readonly overwrites?: readonly string[];
  /** Whether this List can show any of the change before Core's read. */
  readonly presents: boolean;
  readonly apply: (model: DatabaseListPresentationModel) => DatabaseListPresentationModel;
}

const withPresentedRows = (
  model: DatabaseListPresentationModel,
  rows: readonly DatabaseListProjectionRow[],
): DatabaseListPresentationModel => (rows === model.rows ? model : { ...model, rows });

/** How this List shows a change made anywhere in the window. */
const compileDatabaseListPreview = (
  change: LocalDatabaseChange,
  context: DatabaseListValueEchoContext,
  resource: DatabaseListResourceIdentity,
  shown: readonly DatabaseListProjectionRowSnapshot[],
  move?: DatabaseListMovePresentation,
): DatabaseListPreview => {
  const shows = (pageId: string) =>
    shown.some((row) => row.kind === "page" && row.row.page.pageId === pageId);
  if (change.kind === "remove_pages") {
    const removed = new Set(change.pageIds);
    return {
      conflictKeys: change.pageIds.map(databasePresenceConflictKey),
      presents: change.pageIds.some(shows),
      apply: (model) => withPresentedRows(model, applyDatabaseListPageRemoval(model.rows, removed)),
    };
  }
  if (change.kind === "create_page") {
    const { page } = change;
    const source =
      page.dataSourceId === resource.dataSourceId
        ? provisionalDatabasePageRow(page, context)
        : null;
    const first =
      page.placement === "top" &&
      page.databaseViewId === resource.viewId &&
      context.manualDirection !== null;
    return {
      conflictKeys: [databasePresenceConflictKey(page.pageId)],
      presents: source !== null,
      apply: (model) =>
        source
          ? withPresentedRows(
              model,
              applyDatabaseListPageCreation({ rows: model.rows, source, first, context }),
            )
          : model,
    };
  }
  const { values, positions, supported } = parseDatabaseOperationIntents(
    change.operations,
    () =>
      shown.flatMap((item) =>
        item.kind === "page"
          ? [
              {
                pageId: item.row.page.pageId,
                dataSourceId: resource.dataSourceId,
                values: item.row.values,
              },
            ]
          : [],
      ),
    change.impliedValues,
  );
  const presentable = values.every(
    (intent) =>
      intent.dataSourceId === resource.dataSourceId &&
      canPresentDatabaseValueIntent(
        context.properties.find((property) => property.propertyId === intent.propertyId),
        intent,
        intent.propertyId === context.groupPropertyId ||
          intent.propertyId === context.subgroupPropertyId,
      ),
  );
  const echoes: readonly DatabaseListValueEcho[] =
    (supported || move) && presentable
      ? values.map((intent) => ({
          pageId: intent.pageId,
          propertyId: intent.propertyId,
          next: (current) => databaseValueIntentPostImage(intent, current),
        }))
      : [];
  const runs = context.manualDirection
    ? positions.filter(
        (run) =>
          run.viewId === resource.viewId &&
          (run.direction === undefined || run.direction === context.manualDirection),
      )
    : [];
  return {
    ...databaseIntentKeys(values, [
      ...positions.flatMap((run) => run.pageIds),
      ...(move?.rootPageIds ?? []),
    ]),
    presents:
      move !== undefined ||
      echoes.some((echo) => shows(echo.pageId)) ||
      runs.some((run) => run.pageIds.some(shows)),
    apply: (model) => {
      const echoed =
        echoes.length === 0
          ? model
          : applyDatabaseListValueEcho({
              rows: model.rows,
              receiptRows: model.receiptRows,
              echoes,
              context,
            });
      const ordered = runs.reduce(applyDatabaseListPositionPreview, echoed.rows);
      const rows = move ? applyOptimisticDatabaseListDrop({ ...move, rows: ordered }) : ordered;
      return rows === model.rows && echoed.receiptRows === model.receiptRows
        ? model
        : { rows, receiptRows: echoed.receiptRows };
    },
  };
};

type DatabaseListMoveOperation = Extract<
  DatabaseApplyOperationV2,
  { readonly kind: "move_list_occurrences" }
>;

/** The rows a List move names: what it takes along or leaves behind, and where it goes. */
const namedOccurrenceKeys = ({
  initiatorOccurrenceKey,
  selection,
  target,
}: DatabaseListMoveOperation): readonly string[] => [
  initiatorOccurrenceKey,
  ...(selection.kind === "explicit" ? selection.occurrenceKeys : selection.excludedOccurrenceKeys),
  ...(target.kind === "root" ? [] : [target.occurrenceKey]),
];

const listMoveConflict = (): DatabaseViewMutationError =>
  new DatabaseViewMutationError({
    code: "revision_conflict",
    message: getIntl().formatMessage({
      id: "database.useDatabaseListWindow.moveNeedsLatestList",
      defaultMessage: "The List changed before this move was saved. Try the move again.",
    }),
    retryable: true,
  });

const arrangementKey = (context: DatabaseListValueEchoContext): string =>
  JSON.stringify([
    context.groupPropertyId,
    context.subgroupPropertyId,
    context.manualDirection,
    context.rules,
  ]);

export interface DatabaseListWindowStoreDependencies {
  readonly readWindow: (
    request: DatabaseListWindowRequest,
  ) => Promise<AnyDatabaseListWindowSnapshot>;
  readonly edits: LocalDatabaseEdits;
}

export class DatabaseListWindowStore {
  private presentationRevision = 0;
  getPresentationRevision = (): number => this.presentationRevision;
  private canonicalReadGeneration = 0;
  private presentations = 0;
  private context: DatabaseListValueEchoContext | null = null;
  private readonly journal = new ReceiptFencedOptimisticJournal<DatabaseListPresentationModel>({
    onChange: () => {
      this.presentationRevision += 1;
      this.publish({ ...this.state });
    },
  });
  private readonly participant: LocalDatabaseEditParticipant = {
    observe: (edit, receipt) => {
      const { descriptor, context } = this;
      if (
        !descriptor ||
        !context ||
        edit.storeEpoch !== descriptor.resource.storeEpoch ||
        this.covers(receipt) ||
        // Core decides which Pages a search finds.
        (edit.change.kind === "create_page" && descriptor.request.input.searchQuery)
      )
        return null;
      const preview = compileDatabaseListPreview(
        edit.change,
        context,
        descriptor.resource,
        this.state.rows,
      );
      return preview.presents ? this.observe(edit, preview, false) : null;
    },
    membershipOf: (dataSourceId, pageId) => {
      if (dataSourceId !== this.descriptor?.resource.dataSourceId) return undefined;
      for (const snapshot of this.state.rows)
        if (snapshot.kind === "page" && snapshot.row.page.pageId === pageId)
          return snapshot.row.membership.membershipId;
      return undefined;
    },
  };

  private covers(receipt: LocalDatabaseEditReceipt | null): boolean {
    const { active, storeEpoch, commitSeq } = this.state;
    return (
      active && storeEpoch !== null && coversLocalDatabaseEdit({ storeEpoch, commitSeq }, receipt)
    );
  }

  getActivity = () => this.journal.getActivity();
  markRendered = (token: number): void => this.journal.markRendered(token);
  hasPendingPresentation = (): boolean => this.journal.hasWork();
  /** How this List derives rows from values, for previews of edits made elsewhere. */
  setPresentationContext = (context: DatabaseListValueEchoContext): void => {
    const rearranged =
      this.context !== null && arrangementKey(this.context) !== arrangementKey(context);
    this.context = context;
    // The same edit takes another place among rows that are grouped or sorted differently.
    if (rearranged) this.followEdits("authority_revoked");
  };
  /** Shows this window's edits for as long as a List presents the store. */
  attach = (): (() => void) => {
    this.presentations += 1;
    if (this.presentations === 1) this.followEdits("authority_revoked");
    return () => {
      this.presentations -= 1;
      if (this.presentations === 0) this.followEdits("authority_revoked");
    };
  };
  private releaseEdits: (() => void) | null = null;

  /**
   * Starts over from the window's edits. The previews of another query, or of
   * rows this List had not loaded, say nothing about the rows it shows now.
   */
  private followEdits(reason: "authority_revoked" | "store_reset"): void {
    this.releaseEdits?.();
    this.releaseEdits = null;
    this.journal.revoke(reason);
    if (this.presentations > 0)
      this.releaseEdits = this.dependencies.edits.attach(this.participant);
  }

  projectRows = (
    rows: readonly DatabaseListProjectionRow[],
    receiptRows: readonly DatabaseListProjectionRowSnapshot[] = [],
  ) => {
    const projected = this.journal.project(
      { rows, receiptRows },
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

  /**
   * Shows an edit made in this List, here and in every other open surface,
   * before it is sent. `move` carries the slot a List drag resolved.
   */
  present = (edit: LocalDatabaseEdit, move?: DatabaseListMovePresentation): void => {
    const { descriptor, context } = this;
    if (this.presentations === 0 || !descriptor || !context) {
      this.dependencies.edits.begin(edit);
      return;
    }
    const preview = compileDatabaseListPreview(
      edit.change,
      context,
      descriptor.resource,
      this.state.rows,
      move,
    );
    this.dependencies.edits.begin(edit, {
      participant: this.participant,
      observe: () => this.observe(edit, preview, true),
    });
  };

  /**
   * Prepares a List move made over `seen`. Core accepts a move only over the
   * exact occurrences it was made on, and this window's own earlier edits
   * change those. The move is then restated over a read that contains them,
   * naming every Page by the place the person saw it in. A Page someone else
   * has moved since is not there any more, so the move is refused.
   */
  prepareMove = (
    seen: readonly DatabaseListProjectionRow[],
  ): NonNullable<LocalDatabaseEditSubmission<unknown>["prepare"]> => {
    const { descriptor } = this;
    const seenEveryPage = this.state.isComplete;
    return async (operations, preceding) => {
      const move = operations.find((operation) => operation.kind === "move_list_occurrences");
      if (!move || !preceding || move.expectedProjection.coveredCommitSeq >= preceding.commitSeq)
        return operations;
      if (!descriptor || descriptor.resource.storeEpoch !== preceding.storeEpoch)
        throw listMoveConflict();
      const placeByKey = new Map(
        seen.flatMap((row) =>
          row.kind === "page" && row.transientKind === "none"
            ? [[row.key, databaseListOccurrenceKey(row)] as const]
            : [],
        ),
      );
      const missing = new Set(
        namedOccurrenceKeys(move).flatMap((key) => placeByKey.get(key) ?? []),
      );
      const everyPage = move.selection.kind === "all_matching" && seenEveryPage;
      const readsOn = () => everyPage || missing.size > 0;
      const seenPlaces = new Set(placeByKey.values());
      const keyByPlace = new Map<string, string>();
      let window: AnyDatabaseListWindowSnapshot;
      let after: string | null = null;
      do {
        window = await this.readOver(descriptor, preceding, after);
        for (const row of window.rows) {
          if (row.kind !== "page" || row.transientKind !== "none") continue;
          const place = databaseListOccurrenceKey({
            groupKey: row.groupPath[0] ?? null,
            subgroupKey: row.groupPath[1] ?? null,
            ancestorPageIds: row.ancestorPageIds,
            pageId: row.row.page.pageId,
          });
          // A move of everything takes only what the person saw.
          if (everyPage && !seenPlaces.has(place)) throw listMoveConflict();
          keyByPlace.set(place, row.occurrenceKey);
          missing.delete(place);
        }
        after = window.isComplete ? null : window.nextCursor;
      } while (after && readsOn());
      if (missing.size > 0) throw listMoveConflict();
      const relocate = (key: string) => keyByPlace.get(placeByKey.get(key) ?? "") ?? key;
      const { projection } = window;
      const { selection, target } = move;
      const restated: DatabaseListMoveOperation = {
        ...move,
        expectedProjection: {
          scopeKey: projection.scopeKey,
          schemaVersion: projection.schemaVersion,
          revision: projection.revision,
          coveredCommitSeq: projection.coveredCommitSeq,
          effectHash: projection.effectHash,
        },
        initiatorOccurrenceKey: relocate(move.initiatorOccurrenceKey),
        selection:
          selection.kind === "explicit"
            ? { ...selection, occurrenceKeys: selection.occurrenceKeys.map(relocate) }
            : {
                ...selection,
                excludedOccurrenceKeys: selection.excludedOccurrenceKeys.map(relocate),
              },
        target:
          target.kind === "root"
            ? target
            : { ...target, occurrenceKey: relocate(target.occurrenceKey) },
      };
      return operations.map((operation) => (operation === move ? restated : operation));
    };
  };

  /** Reads one window of the List `descriptor` asks for, no older than `receipt`. */
  private async readOver(
    { request, resource }: DatabaseListWindowDescriptor,
    { storeEpoch, commitSeq }: LocalDatabaseEditReceipt,
    after: string | null,
  ): Promise<AnyDatabaseListWindowSnapshot> {
    try {
      const window = await this.dependencies.readWindow({
        ...request,
        input: {
          ...request.input,
          minimumCommitCursor: { storeEpoch, commitSeq },
          ...(after ? { after } : {}),
        },
      });
      assertWindowIdentity(resource, window);
      return window;
    } catch {
      throw listMoveConflict();
    }
  }

  private observe(
    edit: LocalDatabaseEdit,
    preview: DatabaseListPreview,
    own: boolean,
  ): LocalDatabaseEditObserver {
    let pendingReadFloor = Infinity;
    const observed = this.journal.beginObserved<LocalDatabaseEditReceipt>({
      operationIdentity: edit.operationId,
      conflictKeys: preview.conflictKeys,
      overwrites: preview.overwrites,
      apply: preview.apply,
      presented: preview.presents,
      getCommitCursor: (receipt) => {
        // The List of the gesture always reads again below. Another List may
        // have read the commit already, before this window learned of it.
        pendingReadFloor =
          !own && !this.state.loading && this.covers(receipt)
            ? this.canonicalReadGeneration
            : this.canonicalReadGeneration + 1;
        return { storeEpoch: receipt.storeEpoch, commitSeq: receipt.commitSeq };
      },
      isCommitMaterialized: (model) =>
        this.canonicalReadGeneration >= pendingReadFloor && model.receiptRows === this.state.rows,
    });
    if (!own) return observed;
    return {
      ...observed,
      acknowledge: (receipt) => {
        observed.acknowledge(receipt);
        // A failed read keeps the preview and reports itself in the List.
        void this.refresh({ storeEpoch: receipt.storeEpoch, commitSeq: receipt.commitSeq });
      },
    };
  }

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
        this.onInactive();
      }
    };
  };

  isActive(): boolean {
    return this.listeners.size > 0;
  }

  dispose(): void {
    this.releaseEdits?.();
    this.releaseEdits = null;
    this.journal.revoke("authority_revoked");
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
    const queryChanged =
      this.descriptor !== null &&
      descriptor.presentationIdentity !== this.descriptor.presentationIdentity;
    this.descriptor = descriptor;
    if (storeEpochChanged) this.followEdits("store_reset");
    else if (queryChanged) this.followEdits("authority_revoked");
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
        const opened = !this.state.active;
        if (snapshot.windowStart !== 0) {
          throw new Error("Database List first window did not start at zero");
        }
        this.firstSnapshot = snapshot;
        this.acceptedRequestIdentity = descriptor.identity;
        this.canonicalReadGeneration += 1;
        this.publish({
          ...stateFromFirstWindow(snapshot),
          arrangedFor: descriptor.effective,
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
        if (opened) this.followEdits("authority_revoked");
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
    edits: localDatabaseEdits,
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

/** Shows this window's edits over a List's rows, arranged the way `context` describes. */
export const useDatabaseListEditPreviews = (
  store: DatabaseListWindowStore,
  context: DatabaseListValueEchoContext,
): void => {
  useLayoutEffect(() => {
    store.setPresentationContext(context);
  }, [context, store]);
  // A List that opens over older rows shows this window's edits in its first frame.
  useLayoutEffect(() => store.attach(), [store]);
};

export const resetDatabaseListWindowStoresForTests = (): void => {
  sharedListWindowRegistry.reset();
};
