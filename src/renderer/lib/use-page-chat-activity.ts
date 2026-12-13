import { useSyncExternalStore } from "react";
import {
  agentRuntimeActivityStore,
  useAgentRuntimeSessionActivity,
  useSideChatWorking,
  type AgentRuntimeActivityStore,
} from "./agent-runtime-session-activity";
import {
  presentPageChatActivity,
  presentPageChatItemActivity,
  type PageChatActivityPresentation,
} from "./page-chat-activity-presentation";
import {
  chatLiveIndicator,
  runtimeSessionLiveIndicator,
  type SessionLiveIndicator,
} from "./session-execution";
import type { PageChatActivitySummary, PageChatItem } from "./types";

/** A linked chat row; Runtime-bound rows subscribe only to their own Session activity. */
export function usePageChatItemActivity(
  item: PageChatItem,
  store?: AgentRuntimeActivityStore,
): PageChatActivityPresentation {
  const sessionId = item.executionRef ? item.sessionId : null;
  const activity = useAgentRuntimeSessionActivity(sessionId, store);
  const sideChatWorking = useSideChatWorking(sessionId, store);
  return presentPageChatItemActivity(
    item,
    chatLiveIndicator(runtimeSessionLiveIndicator(activity), sideChatWorking),
  );
}

/** A Page's aggregate glyph adds the live status of its bounded linked Runtime chats. */
export function usePageChatActivity(
  summary: PageChatActivitySummary,
  store?: AgentRuntimeActivityStore,
): PageChatActivityPresentation {
  return presentPageChatActivity(
    summary,
    useRuntimeSessionStatuses(summary.runtimeSessionIds, store),
  );
}

/**
 * Live statuses for a bounded set of chats, such as a Page's linked Runtime chats, including
 * their side chats' work. Only changes to those chats re-render the caller; idle chats are absent.
 */
export function useRuntimeSessionStatuses(
  sessionIds: readonly string[],
  store: AgentRuntimeActivityStore = agentRuntimeActivityStore,
): ReadonlyMap<string, SessionLiveIndicator> {
  const key = sessionIds.join("\n");
  const snapshot = useSyncExternalStore(
    (listener) => {
      const releases = key
        ? key.split("\n").map((sessionId) => store.subscribeSession(sessionId, listener))
        : [];
      return () => releases.forEach((release) => release());
    },
    () =>
      key
        ? key
            .split("\n")
            .map(
              (sessionId) =>
                chatLiveIndicator(
                  runtimeSessionLiveIndicator(store.read(sessionId)),
                  store.readSideChatWorking(sessionId),
                ) ?? "",
            )
            .join("\n")
        : "",
  );
  const statuses = new Map<string, SessionLiveIndicator>();
  if (!key) return statuses;
  const values = snapshot.split("\n");
  key.split("\n").forEach((sessionId, index) => {
    const status = values[index];
    if (
      status === "running" ||
      status === "waiting" ||
      status === "approval" ||
      status === "background"
    )
      statuses.set(sessionId, status);
  });
  return statuses;
}
