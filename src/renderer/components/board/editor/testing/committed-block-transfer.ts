import type { BlockTransferCommandResult } from "../../../../../shared/block-transfer";
import type { PublicBlockTransferIntent } from "../../../../../shared/block-transfer-transport";
import { noOpLocalCommit } from "../../../../../shared/testing/local-commit";

const recipeHash = "c".repeat(64);

/** Core's answer to a transfer, which only a complete inverse makes undoable. */
export const committedBlockTransfer = (
  request: PublicBlockTransferIntent,
  { reversible }: { readonly reversible: boolean },
): Extract<BlockTransferCommandResult, { readonly ok: true }> => {
  const { operationId, storeEpoch, rootBlockIds } = request;
  return {
    ok: true,
    localCommit: noOpLocalCommit(storeEpoch),
    value: {
      operationId,
      projectId: request.projectId,
      storeEpoch,
      mode: request.mode,
      duplicate: false,
      sourceRootBlockIds: rootBlockIds,
      resultRootBlockIds: rootBlockIds,
      copiedBlockIds: {},
      transformationEvidence: [],
      finalLocations: {},
      finalLocationRevisions: {},
      documentCommits: [],
      affectedDatabaseBlockIds: [],
      commitSeq: 2,
      committedAt: "2026-09-05T00:00:00Z",
      undoToken: { transferOperationId: operationId, recipeHash, storeEpoch },
      history: reversible ? { recipeOperationId: operationId, recipeHash, storeEpoch } : null,
    },
  };
};
