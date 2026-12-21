import type { OrchestrationV2ConversationMessage } from "@nodex/runtime-contracts";
import type { ProviderAdapterV2PendingDelivery } from "@nodex/provider-core/server/ProviderAdapter";
import { projectMessageForProvider } from "@nodex/runtime-shared/messageContextProjection";
import { providerTurnNotice } from "./RuntimeNotice.ts";

/** Shared with the partial index so recovery reads only unresolved delivery identities. */
export const PENDING_MESSAGE_DELIVERY_PREDICATE = `role = 'user' AND CASE WHEN json_valid(payload_json)
  THEN json_extract(payload_json, '$.delivery') IN ('pending', 'unknown') ELSE 0 END`;
export const MAX_PENDING_MESSAGE_DELIVERIES = 256;

/**
 * What an adapter is sent for `message` and rebuilds its native delivery from. Steering and
 * resume share it, so a delivery confirmed after a restart matches the one that was sent.
 */
export function providerMessageDelivery(
  message: OrchestrationV2ConversationMessage,
): ProviderAdapterV2PendingDelivery {
  return {
    messageId: message.id,
    // A Host-authored provider text replaces the words people read, never their context.
    text: projectMessageForProvider({
      text: message.providerText ?? message.text,
      context: message.context,
    }),
    attachments: message.attachments,
    ...providerTurnNotice(message),
  };
}
