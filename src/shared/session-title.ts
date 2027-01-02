import type { CodexPromptInput } from "./types";

/** The English placeholder stored for a Session that has no title yet. */
export const NEW_CHAT_TITLE = "New chat";

const CHAT_TITLE_MAX_CHARS = 120;

/** As much of some words as names a chat. */
export const chatTitleFromWords = (words: string): string =>
  words.trim().slice(0, CHAT_TITLE_MAX_CHARS).trim() || NEW_CHAT_TITLE;

/**
 * What a new chat is called: a title of its own, or the words that name it. Words come in full and
 * are cut only once Mods have checked them, because half a secret is one no Mod recognizes.
 */
export type ChatNaming = string | { readonly words: string };
export const isChatNamed = (naming: ChatNaming): boolean =>
  typeof naming !== "string" || naming.trim() !== "";

/**
 * A chat started by a message is named by that message until it earns a title of its own. A
 * message of annotations alone is named by the first thing they say, or else by what they quote.
 * One of pasted text alone has no words here: the Host names its chat by how that text begins,
 * which it reads in full.
 */
export function firstMessageNamingWords(
  message: string,
  input?: Pick<CodexPromptInput, "textAnnotations">,
): string {
  const annotations = input?.textAnnotations ?? [];
  return (
    message ||
    annotations.find(({ annotation }) => annotation)?.annotation ||
    annotations[0]?.text ||
    ""
  );
}
