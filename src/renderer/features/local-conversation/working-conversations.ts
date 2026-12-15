import {
  agentRuntimeActivityStore,
  type AgentRuntimeActivityStore,
} from "../../lib/agent-runtime-session-activity";
import { isRemoteSpace } from "../../lib/renderer-space";
import type { AgentRuntimeSessionActivity } from "../../../shared/agent-runtime-api";
import { conversationSnapshotStore } from "./conversation-snapshot-store";
import { followWorkingConversations } from "./agent-runtime-conversation-owner";

/** Chats waiting on the person come first, then the most recently started. */
const byLikelyNext = (left: AgentRuntimeSessionActivity, right: AgentRuntimeSessionActivity) =>
  Number(right.pendingRequestCount > 0) - Number(left.pendingRequestCount > 0) ||
  (right.startedAt ?? right.updatedAt).localeCompare(left.startedAt ?? left.updatedAt);

/**
 * Keeps this window's working chats current while it runs, so choosing any of them shows it at
 * once. Personal Space only: a team Space's chats execute on another computer.
 */
export function followWorkingChats(
  store: AgentRuntimeActivityStore = agentRuntimeActivityStore,
): () => void {
  if (isRemoteSpace()) return () => {};
  // Prime the small key index even when no Agent is working at startup.
  conversationSnapshotStore();
  const sync = () =>
    followWorkingConversations(
      [...store.readAll().values()]
        .sort(byLikelyNext)
        .map(({ sessionId, threadId }) => ({ sessionId, threadId })),
    );
  const unsubscribe = store.subscribeAll(sync);
  sync();
  return () => {
    unsubscribe();
    followWorkingConversations([]);
  };
}
