/** The English placeholder stored for a Session that has no title yet. */
export const NEW_CHAT_TITLE = "New chat";

/** A chat started by a message is named by that message until it earns a title of its own. */
export function firstMessageChatTitle(message: string): string {
  return message.slice(0, 120) || NEW_CHAT_TITLE;
}
