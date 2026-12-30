import { createInteractionHistory, type InteractionHistory } from "@/lib/surface-history/owner";
import type { SurfaceHistoryDirection } from "../../../shared/surface-history";
import { createDatabaseViewMutationHistory } from "./database-view-mutation-history";

/** The history of a View on screen, on a timeline the test can share and close. */
export const mountedDatabaseViewHistory = (
  scopeKey: string,
  timeline: InteractionHistory = createInteractionHistory(),
) => {
  const { history, attach } = createDatabaseViewMutationHistory(scopeKey);
  const replay = async (direction: SurfaceHistoryDirection) =>
    (await history.request(direction).result).status;
  return {
    history,
    timeline,
    unmount: attach(timeline),
    undo: () => replay("undo"),
    redo: () => replay("redo"),
  };
};
