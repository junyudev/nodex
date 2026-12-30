import { documentSessionError } from "./document-session-error";
import { rethrowCoreTransportFailure } from "./local-http";
import {
  parseBlockTransferIntent,
  parseBlockTransferUndoIntent,
  type BlockTransferCommandError,
  type BlockTransferCommandResult,
  type BlockTransferErrorCode,
  type BlockTransferIntent,
  type BlockTransferPresentationPlanResult,
  type BlockTransferReceipt,
  type BlockTransferTransformationEvidence,
  type BlockTransferUndoCommandResult,
  type BlockTransferUndoIntent,
  type BlockTransferUndoReceipt,
} from "../../shared/block-transfer";
import { blockTransferFailure } from "../../shared/block-transfer-transport";
import type { BlockLocation } from "../../shared/block-documents/contracts";
import { CoreModuleResponseError } from "./core-client";
import { coreCommandFailureCode, type CoreRefusalCodes } from "./core-command-failure";
import { applyResultCursor, rendererLocalCommitApply } from "./types";
import { toCoreDatabaseViewPreferencesOverride } from "./database-presentation-adapter";
import type { CoreClientPort, LibraryIntent, LibraryApplyResult } from "./types";

export interface CoreBlockTransferAdapterInput {
  readonly client: CoreClientPort;
  readonly libraryId: string;
  readonly projectId: string | null;
  readonly storeEpoch: string;
  readonly editorHistoryOwnerId?: string;
}

export interface CoreBlockTransferAdapter {
  planPresentation(intent: BlockTransferIntent): Promise<BlockTransferPresentationPlanResult>;
  commit(intent: BlockTransferIntent): Promise<BlockTransferCommandResult>;
  undo(intent: BlockTransferUndoIntent): Promise<BlockTransferUndoCommandResult>;
}

type CoreTransferResult = NonNullable<LibraryApplyResult["outcome"]["block_transfer"]>;
type CoreTransferIntent = Extract<LibraryIntent, { kind: "transfer_blocks" }>["intent"];
type CoreUndoTransferResult = NonNullable<LibraryApplyResult["outcome"]["block_transfer_undo"]>;

const toCoreIntent = (intent: BlockTransferIntent): CoreTransferIntent => ({
  mode: intent.mode,
  root_block_ids: intent.rootBlockIds,
  causal_dependencies: (intent.causalDependencies ?? []).map((dependency) => ({
    document_id: dependency.documentId,
    generation: dependency.generation,
    expected_head_seq: dependency.expectedHeadSeq,
  })),
  source: (() => {
    switch (intent.source.kind) {
      case "library":
        return { kind: "library" as const, library_id: intent.source.libraryId };
      case "page":
        return { kind: "page" as const, page_id: intent.source.pageId };
      case "document":
        return { kind: "document" as const, document_id: intent.source.documentId };
      case "data_source":
        return { kind: "data_source" as const, data_source_id: intent.source.dataSourceId };
    }
  })(),
  target: (() => {
    switch (intent.target.kind) {
      case "library":
        return {
          kind: "library" as const,
          library_id: intent.target.libraryId,
          before_block_id: intent.target.beforeBlockId ?? null,
        };
      case "page":
        return {
          kind: "page" as const,
          page_id: intent.target.pageId,
          parent_block_id: intent.target.parentBlockId ?? null,
          before_block_id: intent.target.beforeBlockId ?? null,
        };
      case "document":
        return {
          kind: "document" as const,
          document_id: intent.target.documentId,
          parent_block_id: intent.target.parentBlockId ?? null,
          before_block_id: intent.target.beforeBlockId ?? null,
        };
      case "data_source":
        return {
          kind: "data_source" as const,
          data_source_id: intent.target.dataSourceId,
          placement:
            intent.target.placement.kind === "direct"
              ? {
                  kind: intent.target.placement.kind,
                  view_id: intent.target.placement.viewId,
                  preferences_override: toCoreDatabaseViewPreferencesOverride(
                    intent.target.placement.preferencesOverride,
                  ),
                  ...(intent.target.placement.groupKey !== undefined
                    ? { group_key: intent.target.placement.groupKey }
                    : {}),
                  before_page_id: intent.target.placement.beforePageId ?? null,
                  sorted_property_values: (intent.target.placement.sortedPropertyValues ?? []).map(
                    (entry) => ({
                      property_id: entry.propertyId,
                      value: entry.value,
                    }),
                  ),
                }
              : {
                  kind: intent.target.placement.kind,
                  view_id: intent.target.placement.viewId,
                  preferences_override: toCoreDatabaseViewPreferencesOverride(
                    intent.target.placement.preferencesOverride,
                  ),
                  expected_projection: {
                    scope_key: intent.target.placement.expectedProjection.scopeKey,
                    schema_version: intent.target.placement.expectedProjection.schemaVersion,
                    revision: intent.target.placement.expectedProjection.revision,
                    covered_commit_seq: intent.target.placement.expectedProjection.coveredCommitSeq,
                    effect_hash: intent.target.placement.expectedProjection.effectHash,
                  },
                  target:
                    intent.target.placement.target.kind === "page"
                      ? {
                          kind: intent.target.placement.target.kind,
                          occurrence_key: intent.target.placement.target.occurrenceKey,
                          edge: intent.target.placement.target.edge,
                        }
                      : intent.target.placement.target.kind === "group"
                        ? {
                            kind: intent.target.placement.target.kind,
                            occurrence_key: intent.target.placement.target.occurrenceKey,
                          }
                        : { kind: intent.target.placement.target.kind },
                },
        };
    }
  })(),
  promotion_policy: intent.promotionPolicy,
});

const assertIntentScope = (
  input: CoreBlockTransferAdapterInput,
  intent: BlockTransferIntent,
): BlockTransferCommandError | null => {
  if (intent.projectId !== input.projectId) {
    return blockTransferFailure(
      "invalid_transfer_request",
      "Block transfer does not match its presentation route",
      { operationId: intent.operationId },
    );
  }
  if (intent.storeEpoch !== input.storeEpoch) {
    return blockTransferFailure(
      "store_epoch_mismatch",
      "Block transfer belongs to another store epoch",
      { operationId: intent.operationId, reloadRequired: true },
    );
  }
  const referencedLibraryIds = [intent.source, intent.target]
    .filter((location) => location.kind === "library")
    .map((location) => location.libraryId);
  if (referencedLibraryIds.some((libraryId) => libraryId !== input.libraryId)) {
    return blockTransferFailure(
      "invalid_transfer_request",
      "Block transfer belongs to another Library",
      { operationId: intent.operationId },
    );
  }
  return null;
};

const fromCoreLocation = (
  location: CoreTransferResult["final_locations"][string],
): BlockLocation => {
  switch (location.kind) {
    case "library":
      return {
        kind: "library",
        libraryId: location.library_id,
        rankKey: location.rank_key,
      };
    case "document":
      return { kind: "document", documentId: location.document_id };
    case "data_source":
      return {
        kind: "data_source",
        databaseBlockId: location.database_id,
        dataSourceId: location.data_source_id,
      };
  }
};

const fromCoreTransformation = (
  evidence: CoreTransferResult["transformation_evidence"][number],
): BlockTransferTransformationEvidence => {
  if (evidence.kind !== "promote" && evidence.kind !== "wrap") {
    throw new Error("Core returned an unsupported Block transformation kind");
  }
  const promotion = (() => {
    if (
      evidence.promotion.kind === "not_requested" ||
      evidence.promotion.kind === "not_applicable" ||
      evidence.promotion.kind === "no_match"
    ) {
      return evidence.promotion;
    }
    if (evidence.promotion.grammar_version !== 1) {
      throw new Error(
        `Core returned unsupported task shorthand grammar v${evidence.promotion.grammar_version}`,
      );
    }
    const grammarVersion = 1 as const;
    if (evidence.promotion.kind === "preserved") {
      return {
        kind: "preserved" as const,
        grammarVersion,
        reason: evidence.promotion.reason,
      };
    }
    return {
      kind: "applied" as const,
      grammarVersion,
      priorityOptionId: evidence.promotion.priority_option_id,
      estimateOptionId: evidence.promotion.estimate_option_id ?? null,
      tagOptionIds: evidence.promotion.tag_option_ids,
      tagNames: evidence.promotion.tag_names,
      createdTagOptionIds: evidence.promotion.created_tag_option_ids,
    };
  })();
  return {
    sourceBlockId: evidence.sourceBlockId,
    resultPageId: evidence.resultPageId,
    kind: evidence.kind,
    sourceBlockType: evidence.sourceBlockType,
    semanticTitleHash: evidence.semanticTitleHash,
    consumedPropertyKeys: evidence.consumedPropertyKeys,
    ...(evidence.wrapperReason == null
      ? {}
      : {
          wrapperReason:
            evidence.wrapperReason as BlockTransferTransformationEvidence["wrapperReason"],
        }),
    bodyRootBlockIds: evidence.bodyRootBlockIds,
    sourceToResultBlockIds: evidence.sourceToResultBlockIds,
    promotion,
  };
};

const fromCoreResult = (
  intent: BlockTransferIntent,
  result: CoreTransferResult,
  duplicate: boolean,
  commitSeq: number,
  committedAt: string,
): BlockTransferReceipt => {
  return {
    operationId: intent.operationId,
    projectId: intent.projectId,
    storeEpoch: intent.storeEpoch,
    mode: result.mode,
    duplicate,
    sourceRootBlockIds: result.source_root_block_ids,
    resultRootBlockIds: result.result_root_block_ids,
    copiedBlockIds: result.copied_block_ids,
    transformationEvidence: result.transformation_evidence.map(fromCoreTransformation),
    finalLocations: Object.fromEntries(
      Object.entries(result.final_locations).map(([blockId, location]) => [
        blockId,
        fromCoreLocation(location),
      ]),
    ),
    finalLocationRevisions: result.final_location_revisions,
    documentCommits: result.document_commits.map((commit) => ({
      documentId: commit.document_id,
      generation: commit.generation,
      baseHeadSeq: commit.base_head_seq,
      headSeq: commit.head_seq,
      updateId: commit.update_id,
      update: Uint8Array.from(commit.update),
      stateVector: Uint8Array.from(commit.state_vector),
    })),
    affectedDatabaseBlockIds: result.affected_database_ids,
    commitSeq,
    committedAt,
    undoToken: result.undo_token
      ? {
          transferOperationId: result.undo_token.transfer_operation_id,
          recipeHash: result.undo_token.recipe_hash,
          storeEpoch: result.undo_token.store_epoch,
        }
      : null,
    history: result.history
      ? {
          recipeOperationId: result.history.recipe_operation_id,
          recipeHash: result.history.recipe_hash,
          storeEpoch: result.history.store_epoch,
        }
      : null,
  };
};

const fromCoreUndoResult = (
  intent: BlockTransferUndoIntent,
  result: CoreUndoTransferResult,
  duplicate: boolean,
  commitSeq: number,
  committedAt: string,
): BlockTransferUndoReceipt => ({
  operationId: intent.operationId,
  projectId: intent.projectId,
  storeEpoch: intent.storeEpoch,
  transferOperationId: result.transfer_operation_id,
  duplicate,
  restoredSourceRootIds: result.restored_source_root_ids,
  removedPageIds: result.removed_page_ids,
  documentCommits: result.document_commits.map((commit) => ({
    documentId: commit.document_id,
    generation: commit.generation,
    baseHeadSeq: commit.base_head_seq,
    headSeq: commit.head_seq,
    updateId: commit.update_id,
    update: Uint8Array.from(commit.update),
    stateVector: Uint8Array.from(commit.state_vector),
  })),
  commitSeq,
  committedAt,
});

const transferRefusalCodes: CoreRefusalCodes<BlockTransferErrorCode> = {
  invalid_input: "unsupported_transfer",
  unauthorized: "invalid_transfer_request",
  agent_turn_ended: "invalid_transfer_request",
  agent_session_unavailable: "invalid_transfer_request",
  agent_generation_changed: "invalid_transfer_request",
  agent_binding_malformed: "invalid_transfer_request",
  not_found: "block_not_found",
  ambiguous: "source_head_mismatch",
  conflict: "source_head_mismatch",
  stale_store_epoch: "store_epoch_mismatch",
  revision_conflict: "source_head_mismatch",
  generation_conflict: "source_head_mismatch",
  head_conflict: "source_head_mismatch",
  patch_not_found: "source_head_mismatch",
  patch_ambiguous: "source_head_mismatch",
  patch_overlap: "source_head_mismatch",
  idempotency_key_reused: "operation_id_collision",
  idempotency_window_expired: "recovery_required",
  legacy_idempotency_unavailable: "recovery_required",
  protected_owner_deletion: "unsupported_transfer",
  document_update_missing_dependencies: "source_head_mismatch",
  invalid_document_schema: "recovery_required",
  materialization_stale: "source_head_mismatch",
  schema_unsupported: "unsupported_transfer",
  store_corrupt: "recovery_required",
  protocol_incompatible: "invalid_transfer_request",
  event_replay_unavailable: "invalid_transfer_request",
  resource_exhausted: "unsupported_transfer",
};
/** What the same refusals mean for taking a transfer back. */
const undoRefusalCodes: Partial<Record<BlockTransferErrorCode, BlockTransferErrorCode>> = {
  block_not_found: "undo_unavailable",
  source_head_mismatch: "undo_conflict",
};
const reloadingRefusals: ReadonlySet<BlockTransferErrorCode> = new Set([
  "store_epoch_mismatch",
  "source_head_mismatch",
  "recovery_required",
]);

const coreFailure = (
  intent: Pick<BlockTransferIntent, "operationId"> & { readonly token?: unknown },
  error: unknown,
): BlockTransferCommandError => {
  if (!(error instanceof CoreModuleResponseError)) {
    return blockTransferFailure("unknown", error instanceof Error ? error.message : String(error), {
      operationId: intent.operationId,
      retryable: documentSessionError(error).retryable,
    });
  }
  const { coreError } = error;
  const options = { operationId: intent.operationId, retryable: coreError.retryable };
  if (coreError.recovery.kind === "database_view_order_preparation")
    return blockTransferFailure("view_order_preparing", error.message, options);
  const undoing = intent.token !== undefined;
  const refusal = coreCommandFailureCode(coreError, transferRefusalCodes);
  const code = (undoing && undoRefusalCodes[refusal]) || refusal;
  const message =
    coreError.code !== "invalid_input"
      ? error.message
      : undoing
        ? "This block move can’t be undone."
        : "These blocks can’t be transferred to that destination.";
  return blockTransferFailure(code, message, {
    ...options,
    reloadRequired: reloadingRefusals.has(code),
  });
};

export const createCoreBlockTransferAdapter = (
  input: CoreBlockTransferAdapterInput,
): CoreBlockTransferAdapter => {
  return {
    planPresentation: async (rawIntent) => {
      let intent: BlockTransferIntent;
      try {
        intent = parseBlockTransferIntent(rawIntent);
      } catch (error) {
        rethrowCoreTransportFailure(error);
        return { ok: false, error: coreFailure(rawIntent, error) };
      }
      const scopeError = assertIntentScope(input, intent);
      if (scopeError) return { ok: false, error: scopeError };
      try {
        const snapshot = await input.client.libraryRead({
          kind: "block_transfer_presentation_plan",
          operation_id: intent.operationId,
          store_epoch: intent.storeEpoch,
          intent: toCoreIntent(intent),
        });
        if (snapshot.value.kind !== "block_transfer_presentation_plan") {
          throw new Error("Core returned the wrong Library read for Block transfer planning");
        }
        const plan = snapshot.value.value;
        if (plan.operation_id !== intent.operationId || plan.mode !== intent.mode) {
          throw new Error("Core returned a mismatched Block transfer presentation plan");
        }
        return {
          ok: true,
          value: {
            operationId: plan.operation_id,
            mode: plan.mode,
            roots: plan.roots.map((root) => {
              if (
                root.transformation_kind !== "promote" &&
                root.transformation_kind !== "wrap" &&
                root.transformation_kind !== "page" &&
                root.transformation_kind !== "page_copy"
              ) {
                throw new Error("Core returned an unsupported Block transfer presentation kind");
              }
              return {
                sourceBlockId: root.source_block_id,
                resultPageId: root.result_page_id,
                transformationKind: root.transformation_kind,
              };
            }),
          },
        };
      } catch (error) {
        rethrowCoreTransportFailure(error);
        return { ok: false, error: coreFailure(intent, error) };
      }
    },
    commit: async (rawIntent) => {
      let intent: BlockTransferIntent;
      try {
        intent = parseBlockTransferIntent(rawIntent);
      } catch (error) {
        rethrowCoreTransportFailure(error);
        return { ok: false, error: coreFailure(rawIntent, error) };
      }
      const scopeError = assertIntentScope(input, intent);
      if (scopeError) return { ok: false, error: scopeError };
      try {
        const committed = await input.client.libraryApply(
          {
            operationId: intent.operationId,
            intent: {
              kind: "transfer_blocks",
              intent: toCoreIntent(intent),
            },
          },
          { editorHistoryOwnerId: input.editorHistoryOwnerId },
        );
        const result = committed.outcome.block_transfer;
        if (!result || committed.receipt.operation_kind !== "transfer_blocks") {
          throw new Error("Core returned the wrong Library commit for Block transfer");
        }
        return {
          ok: true,
          localCommit: rendererLocalCommitApply(committed),
          value: fromCoreResult(
            intent,
            result,
            committed.receipt.duplicate,
            applyResultCursor(committed),
            committed.receipt.committed_at,
          ),
        };
      } catch (error) {
        rethrowCoreTransportFailure(error);
        return { ok: false, error: coreFailure(intent, error) };
      }
    },
    undo: async (rawIntent) => {
      let intent: BlockTransferUndoIntent;
      try {
        intent = parseBlockTransferUndoIntent(rawIntent);
      } catch (error) {
        rethrowCoreTransportFailure(error);
        return { ok: false, error: coreFailure(rawIntent, error) };
      }
      if (intent.projectId !== input.projectId || intent.storeEpoch !== input.storeEpoch) {
        return {
          ok: false,
          error: blockTransferFailure(
            intent.storeEpoch === input.storeEpoch
              ? "invalid_transfer_request"
              : "store_epoch_mismatch",
            "Block transfer Undo belongs to another presentation route or store epoch",
            { operationId: intent.operationId },
          ),
        };
      }
      try {
        const committed = await input.client.libraryApply(
          {
            operationId: intent.operationId,
            intent: {
              kind: "undo_block_transfer",
              token: {
                transfer_operation_id: intent.token.transferOperationId,
                recipe_hash: intent.token.recipeHash,
                store_epoch: intent.token.storeEpoch,
              },
            },
          },
          { editorHistoryOwnerId: input.editorHistoryOwnerId },
        );
        const result = committed.outcome.block_transfer_undo;
        if (!result || committed.receipt.operation_kind !== "undo_block_transfer") {
          throw new Error("Core returned the wrong Library commit for Block transfer Undo");
        }
        return {
          ok: true,
          localCommit: rendererLocalCommitApply(committed),
          value: fromCoreUndoResult(
            intent,
            result,
            committed.receipt.duplicate,
            applyResultCursor(committed),
            committed.receipt.committed_at,
          ),
        };
      } catch (error) {
        rethrowCoreTransportFailure(error);
        return { ok: false, error: coreFailure(intent, error) };
      }
    },
  };
};
