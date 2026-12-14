import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type {
  PageChatWindow,
  ProjectSession,
  ProjectSessionSummaryWindow,
} from "../../shared/types";
import { getCachedProjectSessionDetail } from "./project-session-query-cache";
import { queryKeys } from "./query-keys";
import { projectSessionSummaryToDomain } from "./workbench-session-presentation";

/** A chat as this window already holds it: enough to open it without asking Core first. */
export interface KnownChat {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly archived: boolean;
  /** The Agent Runtime root Thread whose transcript the chat shows, when it is Runtime-bound. */
  readonly rootThreadId: string | null;
  /** The chat's Session when a chat list or a read of the chat holds it; a Page's chat row does not. */
  readonly session: ProjectSession | null;
}

const fromSession = (session: ProjectSession): KnownChat => ({
  sessionId: session.id,
  projectId: session.projectId,
  archived: session.archived,
  rootThreadId: session.executionRef?.threadId ?? null,
  session,
});

/**
 * Finds a chat in what the window has already read: the chat itself, any chat list, or the
 * Linked chats of a Page. Navigation uses it to open a chat at once; the chat's own read then
 * confirms it, so nothing here waits on Core.
 */
export function findKnownChat(client: QueryClient, sessionId: string): KnownChat | null {
  const detail = getCachedProjectSessionDetail(client, sessionId);
  if (detail) return fromSession(detail);
  for (const queryKey of [
    [...queryKeys.projectSessions.all(), "summaries"],
    queryKeys.projectSessions.librarySummariesAll(),
  ]) {
    for (const [, window] of client.getQueriesData<ProjectSessionSummaryWindow>({ queryKey })) {
      const summary = window?.items.find((item) => item.id === sessionId);
      if (summary) return fromSession(projectSessionSummaryToDomain(summary));
    }
  }
  for (const [, windows] of client.getQueriesData<InfiniteData<PageChatWindow>>({
    queryKey: [...queryKeys.pageChats.all(), "detail"],
  })) {
    for (const window of windows?.pages ?? []) {
      const chat = window.items.find((item) => item.sessionId === sessionId);
      if (chat)
        return {
          sessionId,
          projectId: chat.projectId,
          archived: chat.sessionArchived,
          rootThreadId: chat.executionRef?.threadId ?? null,
          session: null,
        };
    }
  }
  return null;
}
