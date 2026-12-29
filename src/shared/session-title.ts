import type { CodexPromptInput } from "./types";

/** The English placeholder stored for a Session that has no title yet. */
export const NEW_CHAT_TITLE = "New chat";

/**
 * A chat started by a message is named by that message until it earns a title of its own. A
 * message of annotations alone is named by the first thing they say, or else by what they quote,
 * and one of pasted text alone by how that text begins.
 */
export function firstMessageChatTitle(
  message: string,
  input?: Pick<CodexPromptInput, "textAnnotations" | "textAttachments">,
): string {
  const annotations = input?.textAnnotations ?? [];
  const words =
    message ||
    annotations.find(({ annotation }) => annotation)?.annotation ||
    annotations[0]?.text ||
    input?.textAttachments?.[0]?.preview;
  return words?.slice(0, 120) || NEW_CHAT_TITLE;
}
