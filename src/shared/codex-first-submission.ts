import type { ConversationOutgoingMessageIdentity } from "./types";
import { createUuidV7 } from "./uuid-v7";

/** Allocates the client-owned identities that stay stable while a first submission creates a Thread. */
export function createCodexOutgoingMessageIdentity(): ConversationOutgoingMessageIdentity {
  return {
    launchId: createUuidV7(),
    clientUserMessageId: createUuidV7(),
  };
}
