import { isRemoteSpace } from "./renderer-space";
import { useEffect } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { subscribeAutomationRunsUpdates, subscribeAutomationChanges } from "./api";
import {
  automationAttentionQueryOptions,
  automationHistoryQueryOptions,
  automationsListQueryOptions,
} from "./query-options";
import { queryKeys } from "./query-keys";

/** Automations run on this desktop, so another Space's window has none to show. */
export const automationsAvailable = () =>
  typeof window !== "undefined" && Boolean(window.api) && !isRemoteSpace();

/** One live subscription per query client, however many Automation reads are mounted. */
const refreshSubscriptions = new WeakMap<QueryClient, { readers: number; stop: () => void }>();

/**
 * Every Automation read lives under one key, so a change to any definition, occurrence or run
 * refreshes the list, its histories and their attention together.
 */
function useAutomationsRefresh(enabled: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const existing = refreshSubscriptions.get(queryClient);
    if (existing) existing.readers += 1;
    else {
      const refresh = () =>
        void queryClient.invalidateQueries({ queryKey: queryKeys.automations.all() });
      const stopChanges = subscribeAutomationChanges(refresh);
      const stopRuns = subscribeAutomationRunsUpdates(refresh);
      refreshSubscriptions.set(queryClient, {
        readers: 1,
        stop: () => {
          stopChanges();
          stopRuns();
        },
      });
    }
    return () => {
      const subscription = refreshSubscriptions.get(queryClient);
      if (!subscription) return;
      subscription.readers -= 1;
      if (subscription.readers > 0) return;
      subscription.stop();
      refreshSubscriptions.delete(queryClient);
    };
  }, [enabled, queryClient]);
}

export function useAutomationsQuery() {
  const enabled = automationsAvailable();
  useAutomationsRefresh(enabled);
  return useQuery({ ...automationsListQueryOptions(), enabled });
}

/** Which Automations have unread runs, are running, or are failing. */
export function useAutomationAttentionQuery() {
  const enabled = automationsAvailable();
  useAutomationsRefresh(enabled);
  return useQuery({ ...automationAttentionQueryOptions(), enabled });
}

/** One Automation's occurrences, newest first; null reads nothing. */
export function useAutomationHistoryQuery(automationId: string | null) {
  const enabled = automationsAvailable() && automationId !== null;
  useAutomationsRefresh(enabled);
  return useInfiniteQuery({ ...automationHistoryQueryOptions(automationId ?? ""), enabled });
}
