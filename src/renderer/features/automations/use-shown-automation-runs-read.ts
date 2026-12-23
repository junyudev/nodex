import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConversationWindowFocus } from "@/features/local-conversation/use-conversation-read-state";
import { setAutomationRunReadState } from "@/lib/automations-runtime";
import { queryKeys } from "@/lib/query-keys";
import type { AutomationAttentionResponse } from "@/lib/types";
import { useAutomationAttentionQuery } from "@/lib/use-automations-query";
import { applyOptimisticRunsRead } from "./automation-cache";
import { unreadRunIdsForSession } from "./automation-model";

/** Marks finished runs read while a focused window shows their result. */
export function useAutomationRunsRead(shownRunIds: readonly string[]) {
  const queryClient = useQueryClient();
  const focused = useConversationWindowFocus();
  const unreadRunKey = focused ? shownRunIds.join("\n") : "";
  // Each run is tried once, so one that cannot be updated is not retried on every refresh.
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    const runIds = unreadRunKey.split("\n").filter((id) => id && !attempted.current.has(id));
    if (runIds.length === 0) return;
    for (const runId of runIds) attempted.current.add(runId);
    const readAt = Date.now();
    queryClient.setQueryData<AutomationAttentionResponse>(
      queryKeys.automations.attention(),
      (attention) => applyOptimisticRunsRead(attention, runIds),
    );
    // Read state is advisory: the refresh shows a run that failed to update as unread again.
    void Promise.allSettled(
      runIds.map((runId) => setAutomationRunReadState({ runId, readAt })),
    ).then(() => queryClient.invalidateQueries({ queryKey: queryKeys.automations.all() }));
  }, [unreadRunKey, queryClient]);
}

/**
 * Showing a run's chat is what reads it, however the chat was reached: a cron run has its own
 * chat, and every beat of a heartbeat lands in the one chat it continues.
 */
export function useShownAutomationRunsRead({
  sessionId,
  shown,
}: {
  sessionId: string | null;
  shown: boolean;
}) {
  const attention = useAutomationAttentionQuery().data?.items;
  useAutomationRunsRead(
    sessionId && shown && attention ? unreadRunIdsForSession(attention, sessionId) : [],
  );
}
