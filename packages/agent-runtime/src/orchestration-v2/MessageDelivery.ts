import type {
  OrchestrationV2ConversationMessage,
  ProviderDriverKind,
} from "@nodex/runtime-contracts";
import type { ProviderAdapterV2PendingDelivery } from "@nodex/provider-core/server/ProviderAdapter";
import { projectMessageForProvider } from "@nodex/runtime-shared/messageContextProjection";
import { encodeCodexAsyncQuestionReplies } from "../nodex/CodexConventions.ts";
import { providerTurnNotice } from "./RuntimeNotice.ts";

/** Shared with the partial index so recovery reads only unresolved delivery identities. */
export const PENDING_MESSAGE_DELIVERY_PREDICATE = `role = 'user' AND CASE WHEN json_valid(payload_json)
  THEN json_extract(payload_json, '$.delivery') IN ('pending', 'unknown') ELSE 0 END`;
export const MAX_PENDING_MESSAGE_DELIVERIES = 256;

/**
 * What `message` says to the Agent it is sent to. Codex reads answers to its own questions from
 * its reply envelope; another Agent that took over the chat gets the words people read.
 */
export function providerMessageText(
  message: Pick<OrchestrationV2ConversationMessage, "text" | "context" | "questionReplies">,
  driver: ProviderDriverKind,
): string {
  const answers = message.questionReplies;
  return projectMessageForProvider({
    text:
      answers?.replyFormat === "codex_question_reply" && driver === "codex"
        ? encodeCodexAsyncQuestionReplies(
            answers.replies.map(({ questionId, question, answer }) => ({
              questionItemId: questionId,
              question,
              answer,
            })),
          )
        : message.text,
    context: message.context,
  });
}

/**
 * What an adapter is sent for `message` and rebuilds its native delivery from. Steering and
 * resume share it, so a delivery confirmed after a restart matches the one that was sent.
 */
export function providerMessageDelivery(
  message: OrchestrationV2ConversationMessage,
  driver: ProviderDriverKind,
): ProviderAdapterV2PendingDelivery {
  return {
    messageId: message.id,
    text: providerMessageText(message, driver),
    attachments: message.attachments,
    ...providerTurnNotice(message),
  };
}
