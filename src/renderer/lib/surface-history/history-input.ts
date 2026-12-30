import { toast } from "@/components/ui/toast";
import type { SurfaceHistoryDirection } from "../../../shared/surface-history";
import type { SurfaceHistoryControls } from "./controls";
import type { HistoryReplayHandle, HistoryReplayResolution } from "./owner";

/** What an Undo or Redo has to say replaces what the one before it said. */
export const CONTENT_HISTORY_TOAST_ID = "content-history";

/** Says why an Undo or Redo did not happen. One with nothing to reverse has nothing to say. */
export const tellRefusedReplay = (resolution: HistoryReplayResolution): void => {
  if (resolution.status === "committed" || resolution.status === "noop") return;
  toast.danger(resolution.reason, { id: CONTENT_HISTORY_TOAST_ID });
};

/** Undo and Redo as a surface's input asks for them, where nothing else could tell a refusal. */
export const historyInputControls = (
  history: Omit<SurfaceHistoryControls, "request"> & {
    request(direction: SurfaceHistoryDirection): HistoryReplayHandle;
  },
): SurfaceHistoryControls => ({
  ...history,
  request: (direction) => {
    void history.request(direction).result.then(tellRefusedReplay);
  },
});
