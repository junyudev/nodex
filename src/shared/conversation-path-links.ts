import { interpretConversationFilePath } from "./conversation-file-path";
import { replyHtmlFile } from "./reply-html";

/** A link or embed whose destination is a file path that Markdown itself does not read as one. */
export interface ConversationPathLink {
  readonly embed: boolean;
  readonly label: string;
  readonly href: string;
  readonly start: number;
  readonly end: number;
}

function destinationEnd(source: string, start: number): number | null {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (character === "\n") return null;
    if (character === "(") depth += 1;
    if (character !== ")") continue;
    if (depth === 0) return index;
    depth -= 1;
  }
  return null;
}

/**
 * Agents write paths with spaces, which are no Markdown destination. Every reader of a reply finds
 * them here in the text Markdown left over, so all of them see the same links and embeds.
 */
export function readConversationPathLinks(text: string): readonly ConversationPathLink[] {
  const links: ConversationPathLink[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/(!?)\[([^\]\n]*)\]\(/gu)) {
    const embed = match[1] === "!";
    const label = match[2]!.trim();
    const from = match.index + match[0].length;
    const to = destinationEnd(text, from);
    if (to === null || match.index < cursor || (!label && !embed)) continue;
    const authored = text.slice(from, to).trim().replaceAll("\\", "/");
    const href =
      authored &&
      (interpretConversationFilePath(authored) ??
        (embed && replyHtmlFile(authored) ? authored : null));
    if (!href) continue;
    links.push({ embed, label, href, start: match.index, end: to + 1 });
    cursor = to + 1;
  }
  return links;
}

/**
 * The Windows path a parsed link or embed names, from its source: Markdown takes the backslash in
 * `C:\Users\me\.nodex` for an escape and drops it.
 */
export function readConversationWindowsDestination(raw: string): string | null {
  const from = raw.indexOf("](") + 2;
  const to = from > 1 ? destinationEnd(raw, from) : null;
  if (to === null) return null;
  const authored = raw
    .slice(from, to)
    .trim()
    .replace(/\s+(?:"[^"]*"|'[^']*')$/u, "")
    .replace(/^<(.*)>$/u, "$1");
  return /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/\/[^/]+\/[^/]+)/u.test(authored)
    ? authored.replaceAll("\\", "/")
    : null;
}
