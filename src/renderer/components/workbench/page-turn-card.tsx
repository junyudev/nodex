import { getIntl, useIntl } from "@/lib/i18n";
import type { ReactNode } from "react";
import type { DatabaseViewRenderRow } from "@/lib/database-view-render-model";
import { toast } from "@/components/ui/toast";
import { readableIpcError } from "@/lib/ipc-error-message";
import { startPageWork, usePresentedPageTurn } from "@/lib/page-work-start";
import { PageTurnView } from "./page-turn";
export function usePageTurnCardChip({
  row,
  onOpenPage,
}: {
  readonly row: DatabaseViewRenderRow;
  readonly onOpenPage?: (pageId: string, label: string) => void;
}): ReactNode {
  const intl = useIntl();
  const turn = usePresentedPageTurn(row.work?.turn);
  if (!turn?.reason || turn.actor.kind === "none") return null;
  const start = () => {
    void startPageWork(turn, row.work?.assignee ?? null).catch((error: unknown) =>
      toast.danger(
        readableIpcError(
          error,
          getIntl().formatMessage({
            id: "workbench.pageTurnCard.startFailed",
            defaultMessage: "Couldn’t start this Page",
          }),
        ),
      ),
    );
  };
  return (
    <PageTurnView
      turn={turn}
      onStart={start}
      onOpenPage={
        onOpenPage
          ? (pageId) =>
              onOpenPage(
                pageId,
                turn.actor.kind === "page"
                  ? (turn.actor.key ??
                      intl.formatMessage({
                        id: "workbench.pageTurnCard.page",
                        defaultMessage: "Page",
                      }))
                  : intl.formatMessage({
                      id: "workbench.pageTurnCard.page",
                      defaultMessage: "Page",
                    }),
              )
          : undefined
      }
    />
  );
}
