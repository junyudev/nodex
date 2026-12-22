import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { contentRoutingContextKey } from "../../shared/content-routing-context";
import type { DatabaseViewRenderModel } from "./database-view-render-model";
import {
  compileDatabaseViewChangeProjection,
  type DatabaseViewOperationProjection,
} from "./database-view-operation-projection";
import {
  coversLocalDatabaseEdit,
  localDatabaseEdits,
  type LocalDatabaseEdit,
  type LocalDatabaseEditObserver,
  type LocalDatabaseEditParticipant,
  type LocalDatabaseEditReceipt,
  type LocalDatabaseEdits,
} from "./local-database-edits";
import { ReceiptFencedOptimisticJournal } from "./receipt-fenced-optimistic-journal";
import { getRendererProjectionInvalidationRegistry } from "./projection-invalidation-service";
import type { ProjectionInvalidationRegistry } from "./projection-invalidation-registry";

let nextPresentationOwner = 0;

/**
 * Owns what one mounted View shows between a local edit and the canonical read
 * that covers it. Edits come from the window's ledger, whichever surface made
 * them; this owner decides how its View shows them and when they retire.
 */
export class DatabaseViewPresentationStore {
  private readonly consumerKey = `database-presentation:${++nextPresentationOwner}`;
  private releaseAuthority: (() => void) | null = null;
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
  private readonly journal = new ReceiptFencedOptimisticJournal<DatabaseViewRenderModel>({
    onChange: () => {
      if (!this.journal.hasWork()) this.pendingDependencyPageIds.clear();
      this.publish();
    },
  });
  private readonly participant: LocalDatabaseEditParticipant = {
    observe: (edit, receipt) => {
      if (
        edit.storeEpoch !== this.model.storeEpoch ||
        coversLocalDatabaseEdit(this.canonicalModel, receipt)
      )
        return null;
      const plan = compileDatabaseViewChangeProjection(this.model, edit.change);
      return plan.presents ? this.observe(edit, plan, false) : null;
    },
    membershipOf: (dataSourceId, pageId) =>
      dataSourceId === this.model.dataSourceId
        ? this.model.query.rows.find((row) => row.page.pageId === pageId)?.membership.membershipId
        : undefined,
  };

  constructor(
    model: DatabaseViewRenderModel,
    private readonly getProjectionRegistry: () => Pick<
      ProjectionInvalidationRegistry,
      "register"
    > = getRendererProjectionInvalidationRegistry,
    private readonly edits: LocalDatabaseEdits = localDatabaseEdits,
  ) {
    this.model = model;
    this.canonicalModel = model;
  }

  private publish(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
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
  isActive = (): boolean => this.listeners.size > 0;
  attach = (): (() => void) => {
    this.presentations += 1;
    if (this.presentations === 1) {
      const releaseRevocations = this.getProjectionRegistry().register({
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
        fence: () => {
          if (this.presentations === 0) return;
          this.revoke();
          this.publish();
        },
        invalidate: () => undefined,
      });
      const releaseEdits = this.edits.attach(this.participant);
      this.releaseAuthority = () => {
        releaseEdits();
        releaseRevocations();
      };
    }
    return () => {
      this.presentations -= 1;
      if (this.presentations > 0) return;
      this.releaseAuthority?.();
      this.releaseAuthority = null;
      this.previousRead = undefined;
      this.revoke();
    };
  };
  markRendered = (token: number): void => this.journal.markRendered(token);

  private revoke(): void {
    this.journal.revoke("authority_revoked");
    this.pendingDependencyPageIds.clear();
  }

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
    if (changed && this.journal.hasWork()) this.publish();
  }

  project(model: DatabaseViewRenderModel, canonicalModel = model) {
    return this.journal.project(
      model,
      { storeEpoch: canonicalModel.storeEpoch, commitSeq: canonicalModel.commitSeq },
      true,
      canonicalModel,
    );
  }

  /**
   * Shows an edit made in this View, here and in every other open surface,
   * before it is sent. `projection` carries what the gesture knows beyond its
   * operations, such as the slot under the pointer.
   */
  present = (edit: LocalDatabaseEdit, projection?: DatabaseViewOperationProjection): void => {
    if (this.presentations === 0) {
      this.edits.begin(edit);
      return;
    }
    this.edits.begin(edit, {
      participant: this.participant,
      observe: () =>
        this.observe(
          edit,
          projection ?? compileDatabaseViewChangeProjection(this.model, edit.change),
          true,
        ),
    });
  };

  private observe(
    edit: LocalDatabaseEdit,
    plan: DatabaseViewOperationProjection,
    own: boolean,
  ): LocalDatabaseEditObserver {
    for (const row of this.model.query.rows) this.pendingDependencyPageIds.add(row.page.pageId);
    let pendingReadFloor = Infinity;
    const observed = this.journal.beginObserved<LocalDatabaseEditReceipt>({
      operationIdentity: edit.operationId,
      conflictKeys: plan.conflictKeys,
      overwrites: plan.overwrites,
      apply: plan.apply,
      // A non-identity fallback over incomplete data keeps the query itself.
      presented: plan.apply(this.model).query !== this.model.query,
      getCommitCursor: (receipt) => {
        plan.acknowledge?.(receipt);
        // The gesture's View always reads again below. Another View may have
        // read the commit already, before this window learned of it.
        pendingReadFloor =
          !own && coversLocalDatabaseEdit(this.canonicalModel, receipt)
            ? this.readGeneration
            : this.readGeneration + 1;
        return { storeEpoch: receipt.storeEpoch, commitSeq: receipt.commitSeq };
      },
      isCommitMaterialized: (model) =>
        plan.proof === "exact"
          ? plan.apply(model) === model
          : this.readGeneration >= pendingReadFloor,
    });
    if (!own) return observed;
    return {
      ...observed,
      acknowledge: (receipt) => {
        observed.acknowledge(receipt);
        void this.repair();
      },
    };
  }

  /** A failed repair stays with the read that failed; the commit already succeeded. */
  private async repair(): Promise<void> {
    try {
      await this.refresh?.();
    } catch {
      // The next canonical read retires the preview.
    }
  }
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
  };
}
