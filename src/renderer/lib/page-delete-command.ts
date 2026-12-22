import { getIntl } from "@/lib/i18n";
import { createUuidV7 } from "../../shared/uuid-v7";
import { localDatabaseEdits } from "./local-database-edits";
import { commitPageLifecycleIntent } from "./page-lifecycle-runtime";

export interface DeletePageCommandInput {
  readonly projectId: string | null;
  readonly pageId: string;
  readonly storeEpoch: string;
  readonly clientSessionId?: string;
}

/**
 * Deletes a Page. Every open View drops it at once and shows it again if Core
 * refuses. Rejects when the Page was not deleted.
 */
export async function deletePage(input: DeletePageCommandInput): Promise<void> {
  const operationId = createUuidV7();
  await localDatabaseEdits.submit(
    {
      operationId,
      storeEpoch: input.storeEpoch,
      change: { kind: "remove_pages", pageIds: [input.pageId] },
    },
    {
      send: async () => {
        const receipt = await commitPageLifecycleIntent({
          kind: "delete",
          projectId: input.projectId,
          pageId: input.pageId,
          operationId,
          ...(input.clientSessionId ? { clientSessionId: input.clientSessionId } : {}),
        });
        if (receipt.lifecycle !== "deleted")
          throw new Error(
            getIntl().formatMessage({
              id: "lib.pageDeleteCommand.deleteFailed",
              defaultMessage: "Failed to delete Page",
            }),
          );
        return receipt;
      },
      receiptOf: ({ storeEpoch, commitSeq }) => ({ storeEpoch, commitSeq, committedRevisions: {} }),
      isUnconfirmed: () => false,
    },
  );
}
