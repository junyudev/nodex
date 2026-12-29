import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { WorkbenchLayoutSnapshot } from "../../shared/workbench-layout";
import { saveWindowSessionLayout } from "./window-sessions";
import { createWindowSessionLayoutPersistence } from "./window-session-layout-persistence";
import type {
  WorkbenchWindowOwner,
  WorkbenchWindowPersistenceSnapshot,
} from "./workbench-window-owner";

const WINDOW_SESSION_LAYOUT_SAVE_DEBOUNCE_MS = 350;
/** A save rewrites the whole layout, and a page can rename its tab every second for hours. */
const WINDOW_SESSION_PAGE_SAVE_INTERVAL_MS = 60_000;

export function useWindowSessionLayoutPersistence(input: {
  readonly sessionId: string;
  readonly initialRevision: number;
  readonly initialLayout: WorkbenchLayoutSnapshot;
  readonly owner: WorkbenchWindowOwner;
}) {
  const { owner } = input;
  const writer = useMemo(
    () =>
      createWindowSessionLayoutPersistence({
        sessionId: input.sessionId,
        initialRevision: input.initialRevision,
        initialLayout: input.initialLayout,
        save: saveWindowSessionLayout,
      }),
    [input.initialLayout, input.initialRevision, input.sessionId],
  );
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  const commit = useCallback(
    (snapshot: WorkbenchWindowPersistenceSnapshot) => {
      clearTimer();
      return writer.commit(snapshot);
    },
    [clearTimer, writer],
  );
  const commitCurrent = useCallback(
    () => commit(owner.capturePersistenceSnapshot()),
    [commit, owner],
  );

  useLayoutEffect(() => {
    const unregisterCommit = owner.registerPersistenceCommit(commit);
    let previous = owner.read();
    let pagesSavedAt = Number.NEGATIVE_INFINITY;
    const schedule = (delayMs: number, onSave?: () => void) => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        onSave?.();
        void commitCurrent().catch((error: unknown) => {
          console.error("Failed to persist Window Session layout", error);
        });
      }, delayMs);
    };
    // Initial materialization may have happened in a child's layout effect before this subscription.
    schedule(WINDOW_SESSION_LAYOUT_SAVE_DEBOUNCE_MS);
    const unsubscribe = owner.subscribe(() => {
      const current = owner.read();
      if (current.windowState === previous.windowState) return;
      const changedByPage = current.presentationRevision === previous.presentationRevision;
      previous = current;
      if (!changedByPage) {
        schedule(WINDOW_SESSION_LAYOUT_SAVE_DEBOUNCE_MS);
        return;
      }
      // The save already waiting takes this change along; a busy page must not keep putting it off.
      if (timerRef.current !== null) return;
      const interval = pagesSavedAt + WINDOW_SESSION_PAGE_SAVE_INTERVAL_MS - performance.now();
      schedule(Math.max(WINDOW_SESSION_LAYOUT_SAVE_DEBOUNCE_MS, interval), () => {
        pagesSavedAt = performance.now();
      });
    });
    return () => {
      unsubscribe();
      unregisterCommit();
      clearTimer();
    };
  }, [clearTimer, commit, commitCurrent, owner]);

  return { commitCurrent, flush: commitCurrent };
}

export const windowSessionLayoutPersistenceTiming = {
  saveDebounceMs: WINDOW_SESSION_LAYOUT_SAVE_DEBOUNCE_MS,
  pageSaveIntervalMs: WINDOW_SESSION_PAGE_SAVE_INTERVAL_MS,
};
