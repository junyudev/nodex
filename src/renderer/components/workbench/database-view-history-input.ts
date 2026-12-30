import { useCallback, useEffect, useEffectEvent, useMemo, type RefObject } from "react";
import { retainPendingHistoryInput } from "@/lib/focused-history";
import { historyInputControls } from "@/lib/surface-history/history-input";
import { usePresentedContent } from "@/lib/surface-history/presented-content";
import { useSurfaceHistoryFocus } from "@/lib/surface-history/use-surface-history-focus";
import type { DatabaseViewMutationHistory } from "./database-view-mutation-history";

/**
 * Gives a View on screen Undo and Redo while the keyboard is in it. The returned function keeps
 * them there after an action that leaves the keyboard nowhere, such as a drop from another
 * surface, until the person goes on somewhere else.
 */
export const useDatabaseViewHistoryInput = (
  elementRef: RefObject<HTMLElement | null>,
  view: {
    readonly viewId: string;
    readonly history: DatabaseViewMutationHistory;
    /** Brings the View up to date with an Undo or Redo of something done in it. */
    readonly onCommitted?: () => void | Promise<void>;
  },
): (() => void) => {
  const { viewId, history } = view;
  const controls = useMemo(() => historyInputControls(history), [history]);
  useSurfaceHistoryFocus(elementRef, controls);
  usePresentedContent(viewId, elementRef);
  const onCommitted = useEffectEvent(() => view.onCommitted?.());
  useEffect(() => history.subscribeReplayCommitted(onCommitted), [history]);
  return useCallback(() => {
    if (elementRef.current) retainPendingHistoryInput(elementRef.current, controls);
  }, [elementRef, controls]);
};
