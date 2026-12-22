import { defineMessages, getIntl } from "@/lib/i18n";
import { withRendererStructuralSpan } from "@/lib/renderer-causal-trace";
import { transferBlocks, applyLibraryModule } from "@/lib/api";
import {
  prepareBlockDocumentStructuralReplay,
  resolveBlockDocumentStructuralMutationParticipant,
  structuralReplayDocuments,
  type StructuralReplayDocument,
} from "@/lib/block-document-mutation-registry";
import {
  commitDatabaseViewOperations,
  DatabaseViewMutationError,
  isUnconfirmedDatabaseViewMutation,
  type DatabaseViewMutationReceipt,
  type DatabaseViewMutationScope,
  type SendDatabaseViewOperations,
} from "@/lib/database-view-row-mutations";
import { localDatabaseEdits } from "@/lib/local-database-edits";
import type { DatabaseViewRenderModel } from "@/lib/database-view-render-model";
import { readTaskShorthandPagePromotionEnabled } from "@/lib/page-promotion-preference";
import {
  abandonPromotion,
  abandonStructuralHistory,
  promotionRetentionResources,
  releaseStructuralHistory,
} from "@/lib/surface-history/structural-resources";
import type {
  HistoryContentAdapter,
  HistoryCommandHandle,
  HistoryReceiptInterpretation,
} from "@/lib/surface-history/owner";
import type {
  BlockTransferCommandResult,
  BlockTransferDataSourcePlacement,
} from "../../../shared/block-transfer";
import type {
  LibraryModuleApplyResult,
  LibraryStructuralHistoryToken,
} from "../../../shared/library-module";
import type {
  DatabaseApplyOperationV2,
  DatabaseDataEditUndoRecipeV2,
  DatabaseListMoveUndoRecipeV2,
} from "../../../shared/database-module-v2";
import { parseDatabaseViewId } from "../../../shared/database-identities";
import { createUuidV7 } from "../../../shared/uuid-v7";
import { libraryContentRoute, projectContentRoute } from "../../../shared/content-routing-context";
import {
  buildBlockToDataSourceTransferIntent,
  containsCanvasBlockDrag,
  containsDatabaseBlockDrag,
  resolvePagePromotionPolicy,
  type LocalBlockDragSession,
} from "./block-transfer/cross-surface-drag";

const messages = defineMessages({
  movePages: {
    id: "database.databaseViewHistoryAdapter.movePages",
    defaultMessage: "Move Pages",
  },
  transferNoInverse: {
    id: "database.databaseViewHistoryAdapter.transferNoInverse",
    defaultMessage: "This transfer has no complete inverse.",
  },
});

export interface DatabaseViewOperationsCommand {
  /** The identity under which the edit is already shown and will be committed. */
  readonly operationId: string;
  readonly model: Pick<
    DatabaseViewRenderModel,
    "libraryId" | "routingContext" | "storeEpoch" | "databaseViewId" | "viewName"
  >;
  readonly operations: readonly DatabaseApplyOperationV2[];
  readonly label?: string;
  /**
   * The edit's own commit, which started with the gesture. History waits for
   * it in order to undo it later; asking again confirms the same edit.
   */
  readonly commit: () => Promise<DatabaseViewMutationReceipt | null>;
  /** Carries what history sends itself: the edit's Undo and Redo. */
  readonly sendOperations?: SendDatabaseViewOperations;
}

export interface DatabaseViewBlockDropCommand {
  readonly operationId: string;
  readonly onAdmitted?: (handle: HistoryCommandHandle<DatabaseViewHistoryReceipt>) => void;
  readonly viewName?: string;
  readonly historyScopeKey: string;
  readonly session: LocalBlockDragSession;
  readonly projectId: string | null;
  readonly storeEpoch: string;
  readonly dataSourceId: string;
  readonly placement: BlockTransferDataSourcePlacement;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export type DatabaseViewHistoryIntent =
  | { readonly kind: "data"; readonly command: DatabaseViewOperationsCommand }
  | { readonly kind: "block_drop"; readonly command: DatabaseViewBlockDropCommand };

type DatabaseViewHistoryRequest =
  | {
      readonly kind: "data";
      readonly scope: DatabaseViewMutationScope;
      readonly operations: readonly DatabaseApplyOperationV2[];
      readonly operationId: string;
      readonly replay: boolean;
    }
  | { readonly kind: "transfer"; readonly request: Parameters<typeof transferBlocks>[1] }
  | {
      readonly kind: "reverse_transfer";
      readonly projectId: string | null;
      readonly request: Parameters<typeof applyLibraryModule>[1];
    };

export type DatabaseViewHistoryReceipt =
  | {
      readonly kind: "data";
      readonly scope: DatabaseViewMutationScope;
      readonly receipt: DatabaseViewMutationReceipt | null;
    }
  | {
      readonly kind: "transfer";
      readonly result: Extract<BlockTransferCommandResult, { readonly ok: true }>;
    }
  | {
      readonly kind: "reverse_transfer";
      readonly projectId: string | null;
      readonly result: Extract<LibraryModuleApplyResult, { readonly ok: true }>;
    };

type DatabaseViewHistoryInverse =
  | {
      readonly kind: "data_edit";
      readonly scope: DatabaseViewMutationScope;
      readonly recipe: DatabaseDataEditUndoRecipeV2;
    }
  | {
      readonly kind: "list_move";
      readonly scope: DatabaseViewMutationScope;
      readonly recipe: DatabaseListMoveUndoRecipeV2;
    }
  | {
      readonly kind: "block_transfer";
      readonly projectId: string | null;
      readonly token: LibraryStructuralHistoryToken;
      readonly documents: readonly StructuralReplayDocument[];
    };

const dataLabel = (command: DatabaseViewOperationsCommand): string => {
  if (command.label) return command.label;
  const { operations, model } = command;
  if (operations.some((operation) => operation.kind === "move_list_occurrences"))
    return getIntl().formatMessage(messages.movePages);
  if (
    operations.some(
      (operation) => operation.kind === "position_page" || operation.kind === "position_pages",
    )
  )
    return getIntl().formatMessage(messages.movePages);
  if (operations.every((operation) => operation.kind === "edit_property_values"))
    return getIntl().formatMessage({
      id: "database.databaseViewHistoryAdapter.changeProperties",
      defaultMessage: "Change Properties",
    });
  return getIntl().formatMessage(
    { id: "database.databaseViewHistoryAdapter.editView", defaultMessage: "Edit {name}" },
    { name: model.viewName },
  );
};

/** Receipt coverage is all-or-nothing: a partial recipe cannot undo a whole gesture. */
export const interpretDatabaseViewHistoryReceipt = (
  value: DatabaseViewHistoryReceipt,
): HistoryReceiptInterpretation<DatabaseViewHistoryInverse> => {
  if (value.kind === "transfer") {
    const { history, projectId, documentCommits } = value.result.value;
    return history
      ? {
          kind: "reversible",
          inverse: {
            kind: "block_transfer",
            projectId,
            token: history,
            documents: structuralReplayDocuments(documentCommits),
          },
        }
      : {
          kind: "barrier",
          reason: getIntl().formatMessage(messages.transferNoInverse),
        };
  }
  if (value.kind === "reverse_transfer") {
    const edit = value.result.value.structuralEdit;
    if (!edit?.history)
      return {
        kind: "barrier",
        reason: getIntl().formatMessage(messages.transferNoInverse),
      };
    return {
      kind: "reversible",
      inverse: {
        kind: "block_transfer",
        projectId: value.projectId,
        token: edit.history,
        documents: structuralReplayDocuments(edit.documentCommits),
      },
    };
  }
  const { receipt, scope } = value;
  if (!receipt) return { kind: "noop" };
  const outcome = receipt.operationOutcomes[0];
  if (
    receipt.operationOutcomes.length === 1 &&
    outcome?.kind === "data_edit" &&
    outcome.operationIndex === 0 &&
    outcome.operationCount === receipt.operationKinds.length &&
    receipt.operationKinds.every((kind) =>
      ["edit_property_values", "position_page", "position_pages", "reverse_data_edit"].includes(
        kind,
      ),
    )
  )
    return outcome.undoRecipe
      ? { kind: "reversible", inverse: { kind: "data_edit", scope, recipe: outcome.undoRecipe } }
      : { kind: "noop" };
  if (
    receipt.operationKinds.length === 1 &&
    ((receipt.operationKinds[0] === "move_list_occurrences" &&
      outcome?.kind === "list_occurrence_move") ||
      (receipt.operationKinds[0] === "undo_list_occurrence_move" &&
        outcome?.kind === "list_occurrence_move_undo")) &&
    receipt.operationOutcomes.length === 1 &&
    outcome.operationIndex === 0
  )
    return {
      kind: "reversible",
      inverse: { kind: "list_move", scope, recipe: outcome.undoRecipe },
    };
  return {
    kind: "barrier",
    reason: getIntl().formatMessage({
      id: "database.databaseViewHistoryAdapter.databaseEditNotReversible",
      defaultMessage:
        "The latest Database edit cannot be reversed. Earlier history has not been executed.",
    }),
  };
};

const prepareBlockDrop = async (
  command: DatabaseViewBlockDropCommand,
  operationId: string,
  promotionPolicy: ReturnType<typeof resolvePagePromotionPolicy>,
): Promise<DatabaseViewHistoryRequest> => {
  const { payload } = command.session;
  if (payload.storeEpoch !== command.storeEpoch)
    throw new Error(
      getIntl().formatMessage({
        id: "database.databaseViewHistoryAdapter.storeGenerationMismatch",
        defaultMessage: "Block transfer belongs to another store generation.",
      }),
    );
  if (containsCanvasBlockDrag(payload))
    throw new Error(
      getIntl().formatMessage({
        id: "database.databaseViewHistoryAdapter.canvasTransferUnsupported",
        defaultMessage: "Canvas can only move between Page Documents, not into a Database View.",
      }),
    );
  if (containsDatabaseBlockDrag(payload))
    throw new Error(
      getIntl().formatMessage({
        id: "database.databaseViewHistoryAdapter.databaseBlockTransferUnsupported",
        defaultMessage: "Database blocks can only move through a typed Database action.",
      }),
    );
  // Let the admitted handle publish source/target feedback before preparation starts.
  await Promise.resolve();
  const participant = resolveBlockDocumentStructuralMutationParticipant(payload.sourceSurfaceId);
  if (!participant)
    throw new Error(
      getIntl().formatMessage({
        id: "database.databaseViewHistoryAdapter.draggedEditorChanged",
        defaultMessage: "The dragged Page editor changed; start the drag again.",
      }),
    );
  const head = await withRendererStructuralSpan(
    {
      gestureIdentity: command.session.sessionId,
      operationIdentity: operationId,
      phase: "source_flush",
      blockCount: payload.rootBlockIds.length,
    },
    () => participant.prepareAndFence(),
  );
  if (head.storeEpoch !== command.storeEpoch)
    throw new Error(
      getIntl().formatMessage({
        id: "database.databaseViewHistoryAdapter.draggedDocumentStoreMismatch",
        defaultMessage: "The dragged Document belongs to another store generation.",
      }),
    );
  return {
    kind: "transfer",
    request: buildBlockToDataSourceTransferIntent({
      operationId,
      projectId: command.projectId,
      storeEpoch: command.storeEpoch,
      payload,
      dataSourceId: command.dataSourceId,
      placement: command.placement,
      altKey: command.altKey,
      promotionPolicy,
      causalDependencies: [
        {
          documentId: head.documentId,
          generation: head.generation,
          expectedHeadSeq: head.expectedHeadSeq,
        },
      ],
    }),
  };
};

/** A command captures its typed transport Adapter once, including optimistic Board delivery. */
export const databaseViewHistoryAdapter = (
  intent: DatabaseViewHistoryIntent,
): HistoryContentAdapter<
  DatabaseViewHistoryIntent,
  DatabaseViewHistoryRequest,
  DatabaseViewHistoryReceipt,
  DatabaseViewHistoryInverse
> => {
  const operationId = intent.kind === "block_drop" ? intent.command.operationId : createUuidV7();
  const promotionPolicy = resolvePagePromotionPolicy({
    preferenceEnabled: readTaskShorthandPagePromotionEnabled(),
    shiftKey: intent.kind === "block_drop" && intent.command.shiftKey,
  });
  const submittedOperationIds = new Set<string>();
  return {
    locate: () => ({
      target: {
        kind: "view",
        viewId: parseDatabaseViewId(
          intent.kind === "data"
            ? intent.command.model.databaseViewId
            : intent.command.placement.viewId,
        ),
      },
      label:
        intent.kind === "data"
          ? intent.command.model.viewName
          : (intent.command.viewName ??
            getIntl().formatMessage({
              id: "database.databaseViewHistoryAdapter.databaseView",
              defaultMessage: "Database View",
            })),
    }),
    describe: (action) =>
      action.kind === "data"
        ? dataLabel(action.command)
        : action.command.altKey
          ? getIntl().formatMessage({
              id: "database.databaseViewHistoryAdapter.copyToDatabase",
              defaultMessage: "Copy to Database",
            })
          : getIntl().formatMessage({
              id: "database.databaseViewHistoryAdapter.moveToDatabase",
              defaultMessage: "Move to Database",
            }),
    prepare: async (action) => {
      if (action.kind === "block_drop")
        return {
          kind: "submit",
          request: await prepareBlockDrop(action.command, operationId, promotionPolicy),
        };
      const { model, operations } = action.command;
      return {
        kind: "submit",
        request: {
          kind: "data",
          scope: { routingContext: model.routingContext, storeEpoch: model.storeEpoch },
          operations,
          operationId: action.command.operationId,
          replay: false,
        },
      };
    },
    prepareInverse: async (inverse) => {
      if (inverse.kind === "block_transfer") {
        await prepareBlockDocumentStructuralReplay(inverse.token.storeEpoch, inverse.documents);
        return {
          kind: "submit",
          request: {
            kind: "reverse_transfer",
            projectId: inverse.projectId,
            request: {
              operationId: createUuidV7(),
              storeEpoch: inverse.token.storeEpoch,
              operation: { kind: "reverse_structural_edit", token: inverse.token },
            },
          },
        };
      }
      return {
        kind: "submit",
        request: {
          kind: "data",
          scope: inverse.scope,
          operationId: createUuidV7(),
          replay: true,
          operations: [
            inverse.kind === "data_edit"
              ? { kind: "reverse_data_edit", recipe: inverse.recipe }
              : { kind: "undo_list_occurrence_move", recipe: inverse.recipe },
          ],
        },
      };
    },
    submit: async (request) => {
      if (request.kind === "data") {
        submittedOperationIds.add(request.operationId);
        try {
          const command = intent.kind === "data" ? intent.command : null;
          const receipt =
            command && !request.replay
              ? await command.commit()
              : await commitDatabaseViewOperations({
                  model: request.scope,
                  operations: request.operations,
                  operationId: request.operationId,
                  ...(command?.sendOperations ? { send: command.sendOperations } : {}),
                });
          return { kind: "committed", receipt: { kind: "data", scope: request.scope, receipt } };
        } catch (error) {
          if (
            !(error instanceof DatabaseViewMutationError) ||
            isUnconfirmedDatabaseViewMutation(error)
          )
            throw error;
          return {
            kind: error.commandError.code === "recovery_required" ? "unrecoverable" : "rejected",
            reason: error.message,
            retryable: error.commandError.retryable,
          };
        }
      }
      if (request.kind === "transfer") {
        const result = await withRendererStructuralSpan(
          {
            gestureIdentity:
              intent.kind === "block_drop" ? intent.command.session.sessionId : operationId,
            operationIdentity: request.request.operationId,
            phase: "transfer_submit",
            blockCount: request.request.rootBlockIds.length,
          },
          () => transferBlocks(request.request.projectId, request.request),
        );
        if (result.ok) return { kind: "committed", receipt: { kind: "transfer", result } };
        return result.error.code === "unknown"
          ? { kind: "unknown", reason: result.error.message }
          : result.error.code === "recovery_required"
            ? { kind: "unrecoverable", reason: result.error.message }
            : { kind: "rejected", reason: result.error.message, retryable: result.error.retryable };
      }
      const result = await applyLibraryModule(
        request.projectId === null ? libraryContentRoute : projectContentRoute(request.projectId),
        request.request,
      );
      if (result.ok)
        return {
          kind: "committed",
          receipt: { kind: "reverse_transfer", projectId: request.projectId, result },
        };
      return result.error.code === "unknown"
        ? { kind: "unknown", reason: result.error.message }
        : result.error.code === "recovery_required"
          ? { kind: "unrecoverable", reason: result.error.message }
          : {
              kind: "rejected",
              reason: result.error.message,
              retryable: result.error.retryable || result.error.code === "revision_conflict",
            };
    },
    interpret: interpretDatabaseViewHistoryReceipt,
    release: (inverse, reason) => {
      if (reason === "discarded")
        for (const operationId of submittedOperationIds) localDatabaseEdits.forsake(operationId);
      if (inverse.kind !== "block_transfer" || reason !== "discarded") return;
      return releaseStructuralHistory(
        inverse.projectId === null ? libraryContentRoute : projectContentRoute(inverse.projectId),
        inverse.token.storeEpoch,
        [inverse.token],
      );
    },
    discardReceipt: (receipt) => {
      if (receipt.kind === "transfer") {
        const { value } = receipt.result;
        return releaseStructuralHistory(
          value.projectId === null ? libraryContentRoute : projectContentRoute(value.projectId),
          value.storeEpoch,
          promotionRetentionResources(value),
        );
      }
    },
    abandon: async (request) => {
      if (request.kind === "data") {
        localDatabaseEdits.forsake(request.operationId);
        return;
      }
      if (request.kind === "transfer") return abandonPromotion(request.request);
      if (request.kind === "reverse_transfer")
        await abandonStructuralHistory(
          request.projectId === null ? libraryContentRoute : projectContentRoute(request.projectId),
          request.request,
        );
    },
  };
};
