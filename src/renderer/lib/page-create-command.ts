import { createUuidV7 } from "../../shared/uuid-v7";
import type { PageLifecycleMutationReceiptV2 } from "../../shared/page-lifecycle-v2";
import { localDatabaseEdits, type LocalDatabaseEditReceipt } from "./local-database-edits";
import type { PageCreateTarget } from "./page-create-target-registry";
import { commitPageLifecycleIntent } from "./page-lifecycle-runtime";
import { describeProvisionalDatabasePage } from "./provisional-database-page";
import type { PageCreateInput, PageCreatePlacement, WorkflowStatus } from "./types";

export interface CreatePageCommandInput {
  readonly target: PageCreateTarget;
  readonly status: WorkflowStatus;
  readonly input: PageCreateInput;
  readonly placement: PageCreatePlacement;
}

export interface PageCreation {
  readonly pageId: string;
  /** Settles once Core has the Page, or rejects with why it does not. */
  readonly committed: Promise<void>;
}

/** What Core numbers in a new Page, which its receipt reports only as identities. */
const creationReceipt = (receipt: PageLifecycleMutationReceiptV2): LocalDatabaseEditReceipt => {
  const { pageId, dataSourceId, membershipId, viewId, viewRankKey } = receipt;
  return {
    storeEpoch: receipt.storeEpoch,
    commitSeq: receipt.commitSeq,
    // Core places a new Page explicitly, which is its position's first revision.
    committedRevisions: viewId && viewRankKey ? { [`position:${viewId}:${pageId}`]: 1 } : {},
    ...(dataSourceId && membershipId
      ? { createdMembership: { dataSourceId, pageId, membershipId } }
      : {}),
  };
};

/**
 * Creates a Page. Every open View of its Data Source shows it before this
 * returns, and takes it back if Core refuses.
 */
export function createPage({
  target,
  status,
  input,
  placement,
}: CreatePageCommandInput): PageCreation {
  const pageId = createUuidV7();
  const operationId = createUuidV7();
  const committed = localDatabaseEdits.submit(
    {
      operationId,
      storeEpoch: target.storeEpoch,
      change: {
        kind: "create_page",
        page: describeProvisionalDatabasePage(
          {
            pageId,
            libraryId: target.libraryId,
            dataSourceId: target.dataSourceId,
            databaseViewId: target.placementViewId,
            placement,
          },
          status,
          input,
        ),
      },
    },
    {
      send: () =>
        commitPageLifecycleIntent({
          kind: "create",
          projectId: target.project.id,
          operationId,
          clientSessionId: target.clientSessionId,
          pageId,
          status,
          input,
          placement,
        }),
      receiptOf: creationReceipt,
      isUnconfirmed: () => false,
    },
  );
  return { pageId, committed: committed.then(() => undefined) };
}
