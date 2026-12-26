import { useQueryClient } from "@tanstack/react-query";
import {
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  acquireContentInteractionHistory,
  contentInteractionHistoryScopeKey,
  type ContentInteractionHistoryScope,
} from "@/lib/content-interaction-history";
import type { InteractionHistory } from "@/lib/surface-history/owner";
import { useSurfaceHistoryFocus } from "@/lib/surface-history/use-surface-history-focus";
import { createValueStore } from "@/lib/value-store";
import { createScheduleHistory, type ScheduleHistory } from "./schedule-history";

/**
 * Keeps the schedules changed on a surface in the timeline of the content around it, so one undo
 * walks back through both. `null` until the surface is attached.
 */
export function useScheduleTimeline(
  root: RefObject<HTMLElement | null>,
  scope: ContentInteractionHistoryScope | null,
): ScheduleHistory | null {
  const client = useQueryClient();
  const [attached] = useState(() =>
    createValueStore<{
      readonly history: ScheduleHistory;
      readonly controls: InteractionHistory;
    } | null>(null),
  );
  const key = scope && contentInteractionHistoryScopeKey(scope);
  const readScope = useEffectEvent(() => scope);
  useLayoutEffect(() => {
    const current = readScope();
    if (key === null || !current) return;
    const lease = acquireContentInteractionHistory(current);
    const history = createScheduleHistory(client, lease.history);
    attached.set({ history, controls: lease.history });
    return () => {
      attached.set(null);
      history.close();
      lease.release();
    };
  }, [attached, client, key]);
  const timeline = useSyncExternalStore(attached.subscribe, attached.get);
  useSurfaceHistoryFocus(root, timeline?.controls ?? null);
  return timeline?.history ?? null;
}
