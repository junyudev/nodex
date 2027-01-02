import type { AgentRuntimeOperations } from "@nodex/agent-runtime/contracts";

/**
 * Conversations a person had with Claude Code outside Nodex: in a terminal, an editor or another
 * app. Nodex keeps a searchable copy once it may, and shows one read-only until it is imported.
 */
export type ExternalHistoryState = AgentRuntimeOperations["external-history.state"]["output"];
export type ExternalConversationReadInput =
  AgentRuntimeOperations["external-history.read"]["input"];
export type ExternalConversationPage = NonNullable<
  AgentRuntimeOperations["external-history.read"]["output"]
>;
export type ExternalConversation = ExternalConversationPage["conversation"];
export type ExternalConversationItem = ExternalConversationPage["items"][number];

/** What a search result says about a chat that is not one of Nodex's. */
export interface ExternalChatSource {
  readonly agent: "claude-code";
  /** Claude Code has deleted the original, so this copy is all there is and cannot be continued. */
  readonly originalRemoved: boolean;
}

const PREFIX = "claude-code:";
/**
 * Stands where a Session id would, in search results, links and `read_session`, so one reference
 * works for every chat a search can find. It never names a Session.
 */
export const externalChatId = (conversationId: string) => `${PREFIX}${conversationId}`;
export const externalConversationId = (chatId: string): string | null =>
  chatId.startsWith(PREFIX) ? chatId.slice(PREFIX.length) : null;
