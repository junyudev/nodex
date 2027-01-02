import { queryOptions, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";

import type { ConversationRuntime } from "./conversation-runtime";
import { useConversationRuntimeOverride } from "./conversation-runtime";

/** While the Agent works, an open card keeps counting. */
const WORKING_REFETCH_MS = 3_000;

export interface ConversationUsageScope {
  readonly threadId: string;
  /** One Turn instead of the whole chat. */
  readonly turnId?: string;
}

const usageQueryOptions = (
  runtime: ConversationRuntime | null,
  scope: ConversationUsageScope | null,
) => {
  const usage = runtime?.usage;
  return queryOptions({
    queryKey: [
      "conversation-usage",
      runtime?.hostId,
      runtime?.sessionId,
      scope?.threadId,
      scope?.turnId ?? null,
    ],
    queryFn: usage && scope ? () => usage.read(scope.threadId, scope.turnId) : skipToken,
    // Nothing announces that more was used, so each opening reads again over the last answer.
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.running ? WORKING_REFETCH_MS : false),
  });
};

/** Mount it only in an open card: reading is all it costs, and it never runs in the background. */
export const useConversationUsage = (scope: ConversationUsageScope | null) =>
  useQuery(usageQueryOptions(useConversationRuntimeOverride(), scope));

/** Whether this chat's Agents record what they use. */
export const useRecordsConversationUsage = (): boolean =>
  useConversationRuntimeOverride()?.usage !== undefined;

/** Reads ahead while the pointer rests where a card is about to open. */
export function usePrefetchConversationUsage(scope: ConversationUsageScope | null): () => void {
  const runtime = useConversationRuntimeOverride();
  const queryClient = useQueryClient();
  return () => {
    if (runtime?.usage && scope) {
      void queryClient.prefetchQuery(usageQueryOptions(runtime, scope));
    }
  };
}
