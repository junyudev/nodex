import type { components } from "@nodex/core-protocol";
import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";
import { type ChatActivity, type ChatCatalogEntry } from "../../shared/chat-search";
import { claudeAgent } from "../../shared/agents/claude";
import { externalChatId, type ExternalConversation } from "../../shared/external-history";
import {
  summaryOf,
  withSessionMetadata,
  type SessionListingSummary,
} from "../app-tools/SessionDiscovery";

export type ChatListingItem =
  components["schemas"]["CollectionWindow_ProjectWorkspaceSessionListingItem"]["items"][number];
export type ChatRuntimeMetadata = AgentRuntimeOperations["sessions.metadata"]["output"][number];

export const CHAT_CATALOG_MAX_ENTRIES = 10_000;
/** A Member's search through a Space host reads their chats on every request, so fewer. */
export const MEMBER_CHAT_CATALOG_MAX_ENTRIES = 1_000;
const CHAT_PREVIEW_MAX_CHARS = 240;

/** The first code points of a preview, without splitting the whole message into an array. */
const leading = (text: string, count: number): string => {
  if (text.length <= count) return text;
  let end = 0;
  let taken = 0;
  for (const character of text) {
    if (taken === count) break;
    end += character.length;
    taken += 1;
  }
  return text.slice(0, end);
};
export interface ChatCatalogItem extends ChatCatalogEntry {
  readonly preview: string;
  readonly opens: { readonly openedAt: number; readonly score: number } | null;
  readonly binding: SessionListingSummary["binding"];
  readonly backend: SessionListingSummary["backend"];
}

const activityOf = (status: string, flags: readonly string[]): ChatActivity => {
  if (status === "systemError") return "error";
  if (flags.includes("waitingOnApproval")) return "waitingOnApproval";
  if (flags.includes("waitingOnUserInput")) return "waitingOnUserInput";
  return status === "active" ? "running" : "idle";
};

/** A conversation held outside Nodex, listed beside the Profile's own chats when a search asks. */
export const projectExternalChat = (
  conversation: ExternalConversation,
  project: { readonly id: string; readonly name: string } | null,
): ChatCatalogItem => ({
  sessionId: externalChatId(conversation.id),
  external: { agent: "claude-code", originalRemoved: conversation.sourceRemovedAt !== null },
  threadId: conversation.threadId,
  title: conversation.title,
  projectId: project?.id ?? null,
  projectName: project?.name ?? null,
  cwd: conversation.cwd,
  branch: conversation.branch,
  pullRequests: [],
  pinned: false,
  pinnedOrder: null,
  unread: false,
  activity: "idle",
  createdAt: Date.parse(conversation.createdAt),
  recencyAt: Date.parse(conversation.updatedAt),
  preview: "",
  opens: null,
  binding: null,
  backend: claudeAgent.capabilities.nativeHistory,
});

/** Catalog and message hits share Core placement and the same bounded presentation. */
export const projectChat = (
  item: ChatListingItem,
  metadata?: ChatRuntimeMetadata,
  includeArchived = false,
): ChatCatalogItem | null => {
  if (
    (!includeArchived && (item.task.session.archived || item.task.thread?.archived)) ||
    item.task.thread?.parent_thread_id ||
    metadata?.relationshipToParent === "subagent"
  )
    return null;
  const base = summaryOf(item);
  const summary = metadata ? withSessionMetadata(base, metadata) : base;
  const createdAt = item.task.thread?.created_at ?? Date.parse(item.task.session.created_at);
  return {
    sessionId: summary.sessionId,
    archived: item.task.session.archived || (item.task.thread?.archived ?? false),
    binding: summary.binding,
    backend: summary.backend,
    threadId: summary.binding?.threadId ?? null,
    title: summary.title,
    preview: leading(summary.preview, CHAT_PREVIEW_MAX_CHARS),
    projectId: summary.projectId,
    projectName: summary.projectName,
    cwd: summary.worktreePath ?? item.task.thread?.cwd ?? null,
    branch: summary.branch,
    pullRequests: summary.pullRequests.map(({ number, title, url, repository }) => ({
      number,
      title,
      url,
      repository,
    })),
    pinned: item.task.session.pinned,
    pinnedOrder: item.task.session.pinned_order ?? null,
    unread: item.task.session.unread,
    activity: activityOf(summary.status.status_type, summary.status.active_flags),
    createdAt,
    recencyAt: summary.recencyAt ?? createdAt,
    opens: summary.opens ? { openedAt: summary.opens.openedAt, score: summary.opens.score } : null,
  };
};
