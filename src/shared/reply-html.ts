import { interpretConversationFilePath } from "./conversation-file-path";
import { classifyImageSource } from "./image-source";

/**
 * The HTML file an embedded address names, or null when it names anything else. A reply shows such
 * a file in place with `![title](page.html)` and opens it with `[title](page.html)`, as it does for
 * pictures, audio and video. The path is absolute, or relative to where the reply's chat works.
 */
export function replyHtmlFile(address: string): string | null {
  const source = classifyImageSource(address);
  const path =
    interpretConversationFilePath(address) ??
    (source.kind === "relative" ? decoded(source.path) : null);
  return (path && /^[^\0\r\n]+?\.html?(?=$|[?#])/iu.exec(path)?.[0]) ?? null;
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** What a view is called where nothing else names it. */
export const replyHtmlName = (file: string): string => file.split(/[\\/]/u).at(-1) || file;

/** What a view is called for a person: its own title, or its file's name without the extension. */
export const replyHtmlTitle = (view: {
  readonly title?: string | null;
  readonly file: string;
}): string => view.title || replyHtmlName(view.file).replace(/\.html?$/iu, "");

/** A complete page keeps its own look; only a fragment takes the chat's styles and controls. */
export function isReplyHtmlDocument(contents: string): boolean {
  // What may come before the root is stepped over one piece at a time. Repeated inside one pattern,
  // a fragment that opens with many comments would backtrack without end.
  const lead = /\s+|<!--[\s\S]*?-->|<\?[^>]*>/uy;
  const root = /<(?:!doctype\s+html|html)(?=[\s/>])/iuy;
  while (lead.test(contents)) root.lastIndex = lead.lastIndex;
  return root.test(contents);
}
