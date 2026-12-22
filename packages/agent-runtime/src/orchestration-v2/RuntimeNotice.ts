import type { OrchestrationV2ConversationMessage } from "@nodex/runtime-contracts";
import type { ProviderAdapterV2NoticeSource } from "@nodex/provider-core/server/ProviderAdapter";

/**
 * A notice is an event Nodex reports because the Agent could not see it for itself: a delegated
 * task's result, question or usage-limit wait, a Chat Wait ending, people writing on a followed
 * thread, or a background command finishing after the Agent's turn ended. Every notice follows one
 * delivery policy: it enters a running turn at its next boundary, starts a turn when the chat is
 * idle, and never interrupts or restarts work.
 *
 * Provider-buffered wakes (the Agent's own CLI already produced output for its own background
 * work) and Nodex's own restart continuations are not notices: there is nothing to hand over.
 *
 * People writing on a followed thread are the exception to joining a running turn: their update
 * is an inbound message the chat may hand back to the Inbox, and a hand-back addresses the message
 * that opened a reply. So it opens a reply of its own, as Nodex's input, once the chat is free.
 */
export function runtimeNoticeSource(
  message: Pick<
    OrchestrationV2ConversationMessage,
    "notification" | "delegatedCompletion" | "delegatedQuestion" | "creationSource"
  >,
): ProviderAdapterV2NoticeSource | undefined {
  if (message.delegatedCompletion !== undefined || message.delegatedQuestion !== undefined)
    return "delegated_task";
  if (message.creationSource === "provider") return undefined;
  switch (message.notification?.source.kind) {
    case "delegated_task":
      return "delegated_task";
    case "wait":
      return "wait";
    case "followed_thread":
      return "followed_thread";
    case "command":
      return "command";
    default:
      return undefined;
  }
}

/** The `notice` field of the adapter turn message that carries `message`, if it is a notice. */
export function providerTurnNotice(message: Parameters<typeof runtimeNoticeSource>[0]): {
  readonly notice?: { readonly source: ProviderAdapterV2NoticeSource };
} {
  const source = runtimeNoticeSource(message);
  return source === undefined ? {} : { notice: { source } };
}

/** Whether a message is a notice that enters a running turn rather than waiting for its own reply. */
export function joinsRunningReply(message: Parameters<typeof runtimeNoticeSource>[0]): boolean {
  const source = runtimeNoticeSource(message);
  return source !== undefined && source !== "followed_thread";
}
