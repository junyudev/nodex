import { getIntl } from "@/lib/i18n";
import type { DatabasePromotionPresentationStore } from "@/lib/database-promotion-presentation";
import { planBlockTransferPresentation } from "@/lib/api";
import { createUuidV7 } from "../../../shared/uuid-v7";
import type { DatabaseViewHistoryModel } from "./database-view-history-adapter";
import { toast } from "@/components/ui/toast";
import { tellRefusedReplay } from "@/lib/surface-history/history-input";
import { projectIdFromContentRoutingContext } from "../../../shared/content-routing-context";
import type { BlockTransferDataSourcePlacement } from "../../../shared/block-transfer";
import {
  buildBlockToDataSourceTransferIntent,
  containsCanvasBlockDrag,
  containsDatabaseBlockDrag,
  endLocalBlockDragSession,
  summarizeBlockPagePromotionReceipt,
  summarizeBlockPageTransferSuccess,
  type LocalBlockDragSession,
} from "./block-transfer/cross-surface-drag";
import type { DatabaseViewMutationHistory } from "./database-view-mutation-history";

export interface DatabaseViewBlockDropCommitCursor {
  readonly storeEpoch: string;
  readonly commitSeq: number;
}

export interface CommitDatabaseViewBlockDropInput {
  readonly presentation?: Pick<DatabasePromotionPresentationStore, "accept">;
  readonly model: DatabaseViewHistoryModel;
  readonly session: LocalBlockDragSession;
  readonly dataSourceId: string;
  readonly placement: BlockTransferDataSourcePlacement;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly mutationHistory: DatabaseViewMutationHistory;
  /** A drop leaves the keyboard nowhere. The View it was made in goes on taking Undo and Redo. */
  readonly retainHistoryInput?: () => void;
  readonly onCommitted?: (cursor?: DatabaseViewBlockDropCommitCursor) => Promise<void> | void;
}

/** One renderer command for Board/List Block promotion; Core owns final meaning. */
export const commitDatabaseViewBlockDrop = async (
  input: CommitDatabaseViewBlockDropInput,
): Promise<boolean> => {
  const { payload } = input.session;
  const { storeEpoch } = input.model;
  endLocalBlockDragSession({ sessionId: input.session.sessionId });
  const projectId = projectIdFromContentRoutingContext(input.model.routingContext);
  if (payload.storeEpoch !== storeEpoch) {
    toast.danger(
      getIntl().formatMessage({
        id: "database.databaseViewBlockDropCommand.storeGenerationMismatch",
        defaultMessage: "Block transfer belongs to another store generation.",
      }),
    );
    return false;
  }
  if (containsCanvasBlockDrag(payload)) {
    toast.info(
      getIntl().formatMessage({
        id: "database.databaseViewBlockDropCommand.canvasTransferUnsupported",
        defaultMessage: "Canvas can only move between Page Documents, not into a Database View.",
      }),
    );
    return false;
  }
  if (containsDatabaseBlockDrag(payload)) {
    toast.info(
      getIntl().formatMessage({
        id: "database.databaseViewBlockDropCommand.databaseBlockTransferUnsupported",
        defaultMessage: "Database blocks can only move through a typed Database action.",
      }),
    );
    return false;
  }
  const operationId = createUuidV7();
  const presentationPlan = input.presentation
    ? planBlockTransferPresentation(
        projectId,
        buildBlockToDataSourceTransferIntent({
          operationId,
          projectId,
          storeEpoch,
          payload,
          dataSourceId: input.dataSourceId,
          placement: input.placement,
          altKey: input.altKey,
          promotionPolicy: "literal",
        }),
      )
    : undefined;
  let committed;
  try {
    committed = await input.mutationHistory.executeBlockDrop({
      operationId,
      onAdmitted: (handle) => {
        input.retainHistoryInput?.();
        input.presentation?.accept({
          operationId,
          gestureIdentity: input.session.sessionId,
          storeEpoch,
          rootBlockIds: payload.rootBlockIds,
          previews:
            input.session.promotionPreviews ??
            payload.rootBlockIds.map((rootBlockId) => ({ rootBlockId, title: "" })),
          placement: input.placement,
          mode: input.altKey ? "copy" : "move",
          plan: presentationPlan,
          refresh: (cursor) => input.onCommitted?.(cursor),
          observe: (listener) =>
            handle.observe((state) => {
              if (state.status !== "committed") return listener(state);
              if (state.receipt.kind !== "transfer") return listener({ status: "noop" });
              listener({ ...state, receipt: state.receipt.result.value });
            }),
        });
      },
      model: input.model,
      session: input.session,
      dataSourceId: input.dataSourceId,
      placement: input.placement,
      altKey: input.altKey,
      shiftKey: input.shiftKey,
    });
  } catch (error) {
    toast.danger(
      error instanceof Error
        ? error.message
        : getIntl().formatMessage({
            id: "database.databaseViewBlockDropCommand.transferUnconfirmed",
            defaultMessage: "The transfer could not be confirmed.",
          }),
    );
    return false;
  }
  if (!committed) return false;
  const { result, undo } = committed;
  const shorthandFeedback = summarizeBlockPagePromotionReceipt(result.value);
  toast.success(
    summarizeBlockPageTransferSuccess(input.altKey ? "copy" : "move", payload.rootBlockIds.length),
    {
      id: `block-transfer:${result.value.operationId}`,
      ...(shorthandFeedback ? { description: shorthandFeedback.message } : {}),
      ...(result.value.history
        ? {
            action: {
              label: getIntl().formatMessage({
                id: "database.databaseViewBlockDropCommand.undo",
                defaultMessage: "Undo",
              }),
              onClick: () => {
                // The button took the keyboard, and goes with the toast.
                input.retainHistoryInput?.();
                void undo().then((undone) => {
                  if (undone.status !== "noop") return tellRefusedReplay(undone);
                  toast.info(
                    getIntl().formatMessage({
                      id: "database.databaseViewBlockDropCommand.transferNoLongerUndoable",
                      defaultMessage: "This transfer is no longer the latest undoable action.",
                    }),
                  );
                });
              },
            },
          }
        : {}),
    },
  );
  const cursor =
    result.localCommit.status === "committed"
      ? {
          storeEpoch: result.localCommit.commit.store_epoch,
          commitSeq: result.localCommit.commit.commit_seq,
        }
      : {
          storeEpoch: result.localCommit.observed.store_epoch,
          commitSeq: result.localCommit.observed.commit_head,
        };
  if (!input.presentation) await input.onCommitted?.(cursor);
  return true;
};
