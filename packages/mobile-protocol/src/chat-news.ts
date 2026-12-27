import type { ChatSummary } from "./models";

type AskingFacts = Pick<ChatSummary, "status" | "pendingRequestCount">;

/** Whether a chat asks for its person now, itself or for a side chat. */
export const chatAsks = (chat: AskingFacts): boolean =>
  chat.status === "waiting" || chat.pendingRequestCount > 0;

/**
 * Whether a chat has something new to tell its person: it asks for them, or its own conversation
 * moved on since they last saw it. A side chat's reply only leads through its source chat, whose
 * own last reply is old, so presenting that chat as news would tell the wrong reply.
 */
export const chatHasNews = (
  chat: AskingFacts & Pick<ChatSummary, "unread" | "unreadFromSideChat">,
): boolean => chat.unread && (!chat.unreadFromSideChat || chatAsks(chat));
