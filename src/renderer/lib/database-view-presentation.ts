import { getIntl } from "@/lib/i18n";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { contentRoutingContextKey } from "../../shared/content-routing-context";
import type { DatabaseApplyOperationV2 } from "../../shared/database-module-v2";
import type { DatabaseViewRenderModel } from "./database-view-render-model";
import { compileDatabaseViewOperationProjection } from "./database-view-operation-projection";
import { DatabaseOwnRevisionChain } from "./database-own-revision-chain";
import {
  commitDatabaseViewOperations,
  DatabaseViewMutationError,
} from "./database-view-row-mutations";
import { ReceiptFencedOptimisticJournal } from "./receipt-fenced-optimistic-journal";
import { getRendererProjectionInvalidationRegistry } from "./projection-invalidation-service";
import type { ProjectionInvalidationRegistry } from "./projection-invalidation-registry";

let nextPresentationOwner = 0;

export const classifyDatabasePresentationFailure = (error: Error): "rejected" | "unknown" =>
  error instanceof DatabaseViewMutationError && error.commandError.code !== "unknown"
    ? "rejected"
    : "unknown";

export const databaseOperationsRequirePlacementFence = (
  operations: readonly DatabaseApplyOperationV2[],
): boolean =>
  operations.some(
    (operation) =>
      operation.kind === "position_page" ||
      operation.kind === "position_pages" ||
      operation.kind === "move_list_occurrences" ||
      operation.kind === "undo_list_occurrence_move" ||
      (operation.kind === "reverse_data_edit" && operation.recipe.positionStates.length > 0),
  );

export const databasePresentationFailure = (
  error: Error | undefined,
  outcome: "rejected" | "unknown" | undefined,
): Error => {
  const cause =
    error ??
    new Error(
      getIntl().formatMessage({
        id: "lib.databaseViewPresentation.unconfirmed",
        defaultMessage: "The Database edit was not confirmed.",
      }),
    );
  if (outcome !== "rejected" || cause instanceof DatabaseViewMutationError) return cause;
  return new DatabaseViewMutationError({
    code: "revision_conflict",
    message: cause.message,
    retryable: true,
  });
};

/** One bounded read source owns presentation; durable history may retain its command Adapter. */
export class DatabaseViewPresentationStore {
  private readonly consumerKey = `database-presentation:${++nextPresentationOwner}`;
  private releaseRevocations: (() => void) | null = null;
  private authorityGeneration = 0;
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private model: DatabaseViewRenderModel;
  private canonicalModel: DatabaseViewRenderModel;
  private previousRead:
    | { readonly identity: DatabaseViewRenderModel; readonly generation: number | undefined }
    | undefined;
  private readGeneration = 0;
  private presentations = 0;
  private refresh: (() => Promise<void> | void) | undefined;
  private readonly pendingDependencyPageIds = new Set<string>();
  private readonly revisions = new DatabaseOwnRevisionChain((dataSourceId, pageId) =>
    dataSourceId === this.model.dataSourceId
      ? this.model.query.rows.find((row) => row.page.pageId === pageId)?.membership.membershipId
      : undefined,
  );
  private readonly journal = new ReceiptFencedOptimisticJournal<DatabaseViewRenderModel>({
    onChange: () => {
      if (!this.journal.hasWork()) this.pendingDependencyPageIds.clear();
      this.revision += 1;
      for (const listener of this.listeners) listener();
    },
  });

  constructor(
    model: DatabaseViewRenderModel,
    private readonly getProjectionRegistry: () => Pick<
      ProjectionInvalidationRegistry,
      "register"
    > = getRendererProjectionInvalidationRegistry,
  ) {
    this.model = model;
    this.canonicalModel = model;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = (): number => this.revision;
  getActivity = () => this.journal.getActivity();
  hasWork = (): boolean => this.journal.hasWork();
  hasPendingPlacement = (): boolean =>
    this.journal.hasMatchingConflict((keys) => keys.includes("database:placement"));
  isActive = (): boolean => this.listeners.size > 0;
  attach = (): (() => void) => {
    this.presentations += 1;
    if (this.presentations === 1) {
      const revoke = () => {
        if (this.presentations === 0) return;
        this.authorityGeneration += 1;
        this.journal.revoke("authority_revoked");
        this.revisions.clear();
        this.pendingDependencyPageIds.clear();
        for (const listener of this.authorityListeners) listener();
        this.revision += 1;
        for (const listener of this.listeners) listener();
      };
      this.releaseRevocations = this.getProjectionRegistry().register({
        scope: { ...this.model.routingContext, libraryId: this.model.libraryId },
        consumerKey: this.consumerKey,
        projectionEffects: "ignore",
        getDependencies: () => ({
          databaseIds: [this.model.databaseId],
          dataSourceIds: [this.model.dataSourceId],
          viewIds: [this.model.databaseViewId],
          pageIds: [
            ...new Set([
              ...this.model.query.rows.map((row) => row.page.pageId),
              ...this.pendingDependencyPageIds,
            ]),
          ],
        }),
        getCursor: () => ({
          storeEpoch: this.canonicalModel.storeEpoch,
          commitSeq: this.canonicalModel.commitSeq,
        }),
        fence: revoke,
        invalidate: () => undefined,
      });
    }
    return () => {
      this.presentations -= 1;
      if (this.presentations > 0) return;
      this.releaseRevocations?.();
      this.releaseRevocations = null;
      this.previousRead = undefined;
      this.journal.revoke("authority_revoked");
      this.revisions.clear();
      this.pendingDependencyPageIds.clear();
      for (const listener of this.authorityListeners) listener();
    };
  };
  markRendered = (token: number): void => this.journal.markRendered(token);
  discard = (operationId: string): void => {
    this.journal.discard(operationId);
  };

  update(
    model: DatabaseViewRenderModel,
    refresh?: () => Promise<void> | void,
    canonicalModel = model,
    readGeneration?: number,
    readIdentity = canonicalModel,
  ): void {
    const previous = this.previousRead;
    const changed =
      previous !== undefined &&
      (readGeneration !== undefined
        ? previous.generation !== undefined && readGeneration > previous.generation
        : readIdentity !== previous.identity);
    if (
      !previous ||
      readGeneration === undefined ||
      previous.generation === undefined ||
      readGeneration >= previous.generation
    )
      this.previousRead = { identity: readIdentity, generation: readGeneration };
    if (
      canonicalModel.storeEpoch !== this.canonicalModel.storeEpoch ||
      canonicalModel.commitSeq < this.canonicalModel.commitSeq
    )
      return;
    if (changed) this.readGeneration += 1;
    this.model = model;
    this.canonicalModel = canonicalModel;
    this.refresh = refresh;
    for (const listener of this.authorityListeners) listener();
    if (changed && this.journal.hasWork()) {
      this.revision += 1;
      for (const listener of this.listeners) listener();
    }
  }

  private readonly authorityListeners = new Set<() => void>();

  private waitForAuthority(storeEpoch: string, commitSeq: number): Promise<boolean> {
    if (this.presentations === 0) return Promise.resolve(false);
    const generation = this.authorityGeneration;
    const check = () =>
      this.canonicalModel.storeEpoch === storeEpoch && this.canonicalModel.commitSeq >= commitSeq;
    if (check()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const listener = () => {
        if (
          generation === this.authorityGeneration &&
          this.presentations > 0 &&
          this.model.storeEpoch === storeEpoch &&
          !check()
        )
          return;
        this.authorityListeners.delete(listener);
        resolve(generation === this.authorityGeneration && this.presentations > 0 && check());
      };
      this.authorityListeners.add(listener);
    });
  }

  project(model: DatabaseViewRenderModel, canonicalModel = model) {
    return this.journal.project(
      model,
      { storeEpoch: canonicalModel.storeEpoch, commitSeq: canonicalModel.commitSeq },
      true,
      canonicalModel,
    );
  }

  submit = async (
    request: Parameters<typeof commitDatabaseViewOperations>[0],
    transport: typeof commitDatabaseViewOperations = commitDatabaseViewOperations,
    projection?: ReturnType<typeof compileDatabaseViewOperationProjection>,
  ): ReturnType<typeof commitDatabaseViewOperations> => {
    if (this.presentations === 0) return transport(request);
    for (const row of this.model.query.rows) this.pendingDependencyPageIds.add(row.page.pageId);
    const sent = {
      ...request,
      operations: this.revisions.rebase(request.operationId, request.operations),
    };
    const plan = projection ?? compileDatabaseViewOperationProjection(this.model, sent.operations);
    const placement = databaseOperationsRequirePlacementFence(sent.operations);
    let pendingReadFloor = Infinity;
    const result = await this.journal.run({
      operationIdentity: request.operationId,
      conflictKeys: placement ? [...plan.conflictKeys, "database:placement"] : plan.conflictKeys,
      apply: plan.apply,
      // A non-identity fallback over incomplete data keeps the query itself.
      presented: plan.apply(this.model).query !== this.model.query,
      runRemote: () => transport(sent),
      getCommitCursor: (receipt) => {
        if (receipt) plan.acknowledge?.(receipt);
        this.revisions.acknowledge(request.operationId, sent.operations, receipt);
        pendingReadFloor = this.readGeneration + 1;
        return receipt && { storeEpoch: receipt.storeEpoch, commitSeq: receipt.commitSeq };
      },
      isCommitMaterialized: (model) =>
        plan.proof === "exact"
          ? plan.apply(model) === model
          : this.readGeneration >= pendingReadFloor,
      remoteLane: placement ? "database-view:position" : undefined,
      classifyFailure: classifyDatabasePresentationFailure,
      refresh: async (cursor) => {
        if (!cursor) return true;
        await this.refresh?.();
        return await this.waitForAuthority(cursor.storeEpoch, cursor.commitSeq);
      },
    });
    if (!result.ok) {
      if (result.outcome === "rejected") this.revisions.reject(request.operationId);
      throw databasePresentationFailure(result.error, result.outcome);
    }
    if (result.result === null && request.operationId) this.discard(request.operationId);
    return result.result ?? null;
  };
}

export const databaseViewPresentationIdentity = (model: DatabaseViewRenderModel): string =>
  JSON.stringify([
    model.libraryId,
    contentRoutingContextKey(model.routingContext),
    model.storeEpoch,
    model.databaseId,
    model.dataSourceId,
    model.databaseViewId,
    model.query.view.config,
  ]);

/** An addressed journal read consumes its observed revision before projecting a render handoff. */
function projectDatabaseViewPresentation(
  owner: DatabaseViewPresentationStore,
  revision: number,
  model: DatabaseViewRenderModel,
  canonicalModel: DatabaseViewRenderModel,
) {
  if (revision !== owner.getSnapshot()) return { model, renderToken: null };
  return owner.project(model, canonicalModel);
}

export function useDatabaseViewPresentation(
  model: DatabaseViewRenderModel,
  refresh: (() => Promise<void> | void) | undefined,
  transport: typeof commitDatabaseViewOperations,
  canonicalModel = model,
  canonicalReadGeneration?: number,
  readIdentity = canonicalModel,
) {
  const identity = databaseViewPresentationIdentity(model);
  // The first model seeds this mounted read owner; later reads update that same owner.
  const [presentation, setPresentation] = useState(() => ({
    identity,
    owner: new DatabaseViewPresentationStore(model),
  }));
  if (presentation.identity !== identity) {
    setPresentation({ identity, owner: new DatabaseViewPresentationStore(model) });
  }
  const { owner } = presentation;
  const revision = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  useLayoutEffect(() => owner.attach(), [owner]);
  useLayoutEffect(() => {
    owner.update(model, refresh, canonicalModel, canonicalReadGeneration, readIdentity);
  }, [owner, model, refresh, canonicalModel, canonicalReadGeneration, readIdentity]);
  const projected =
    presentation.identity === identity
      ? projectDatabaseViewPresentation(owner, revision, model, canonicalModel)
      : { model, renderToken: null };
  useLayoutEffect(() => {
    if (projected.renderToken !== null) owner.markRendered(projected.renderToken);
  }, [owner, projected.renderToken]);
  return {
    model: projected.model,
    owner,
    submit: (
      request: Parameters<typeof transport>[0],
      projection?: ReturnType<typeof compileDatabaseViewOperationProjection>,
    ) => owner.submit(request, transport, projection),
  };
}
