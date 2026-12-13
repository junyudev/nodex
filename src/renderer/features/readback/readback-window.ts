import { useEffect } from "react";
import { subscribeReadbackEvents } from "../../lib/readback-events";
import { recordReadback, type ReadbackAction } from "./readback-analytics";
import { createReadbackStore, type ReadbackStore } from "./readback-store";

const record = (action: ReadbackAction) => recordReadback("window", action);

/** This window's Readbacks on screen. */
export const readbackStore: ReadbackStore = createReadbackStore({
  onClose: (_readback, reason) => record(reason),
});

/** Admits the Readbacks Main sends this window for as long as the caller is mounted. */
export function useReadbackEvents(store: ReadbackStore = readbackStore): void {
  useEffect(
    () =>
      subscribeReadbackEvents((event) => {
        if (event.type === "show") record("shown");
        store.apply(event);
      }),
    [store],
  );
}

export const recordReadbackStopped = (): void => record("stopped");
