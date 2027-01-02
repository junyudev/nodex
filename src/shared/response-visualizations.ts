import { fromMarkdown } from "mdast-util-from-markdown";
import { directiveFromMarkdown } from "mdast-util-directive";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { directive } from "micromark-extension-directive";
import { gfm } from "micromark-extension-gfm";
import type { Nodes, PhrasingContent } from "mdast";
import { prepareConversationVisualizationMarkers } from "./conversation-markdown-display";
import {
  readConversationPathLinks,
  readConversationWindowsDestination,
} from "./conversation-path-links";
import { replyHtmlFile } from "./reply-html";

/** An HTML view a reply shows in place, and where its source writes it. */
export interface ReplyHtmlView {
  readonly file: string;
  readonly title: string;
  /** Another Thread whose file this is; null for the reply's own. */
  readonly threadId: string | null;
  readonly start: number;
  readonly end: number;
}

/**
 * The HTML views a reply shows, in order, with the source their positions refer to. A view is an
 * embed that stands in a paragraph, or an explicit marker on its own line. One inside a table,
 * heading, link or code only names its file, as the transcript shows it.
 */
export function readReplyHtmlViews(text: string): {
  readonly source: string;
  readonly views: readonly ReplyHtmlView[];
} {
  const source = prepareConversationVisualizationMarkers(text);
  const views: ReplyHtmlView[] = [];
  if (!/\.html?\b/iu.test(source)) return { source, views };
  const add = (
    node: Nodes,
    file: string | null | undefined,
    title: string | null | undefined,
    threadId: string | null = null,
  ) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (file && start !== undefined && end !== undefined)
      views.push({ file, title: title?.trim() ?? "", threadId, start, end });
  };
  const definitions = new Map<string, string>();
  const define = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
    else if ("children" in node) node.children.forEach(define);
  };
  const embed = (node: PhrasingContent) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const raw = source.slice(start, end);
    if (node.type === "image")
      add(node, replyHtmlFile(readConversationWindowsDestination(raw) ?? node.url), node.alt);
    else if (node.type === "imageReference")
      add(node, replyHtmlFile(definitions.get(node.identifier) ?? ""), node.alt);
    else if (node.type === "text")
      for (const link of readConversationPathLinks(raw)) {
        const file = link.embed ? replyHtmlFile(link.href) : null;
        if (file)
          views.push({
            file,
            title: link.label,
            threadId: null,
            start: start + link.start,
            end: start + link.end,
          });
      }
  };
  const visit = (node: Nodes): void => {
    if (node.type === "leafDirective" && node.name === "codex-inline-vis") {
      const attributes = node.attributes ?? {};
      add(node, attributes.file ?? attributes.path, attributes.title, attributes.threadId || null);
      return;
    }
    if (node.type === "paragraph") return node.children.forEach(embed);
    if (node.type === "heading" || node.type === "table") return;
    if ("children" in node) node.children.forEach(visit);
  };
  const root = fromMarkdown(source, {
    extensions: [gfm(), directive()],
    mdastExtensions: [gfmFromMarkdown(), directiveFromMarkdown()],
  });
  define(root);
  visit(root);
  return { source, views };
}

/**
 * A reply for a surface that cannot run its views: each becomes what `place` writes for it. An
 * address that only names an HTML file, such as one in a table, is left to the surface.
 */
export function replaceReplyHtmlViews(
  text: string,
  place: (view: ReplyHtmlView) => string,
): string {
  const { source, views } = readReplyHtmlViews(text);
  if (views.length === 0) return text;
  let replaced = "";
  let written = 0;
  for (const view of views) {
    replaced += source.slice(written, view.start) + place(view);
    written = view.end;
  }
  return replaced + source.slice(written);
}

/** Capture only ordinary documents owned by this reply. Cross-thread references resolve at display. */
export const responseVisualizationFiles = (text: string, threadId: string): string[] => [
  ...new Set(
    readReplyHtmlViews(text).views.flatMap((view) =>
      view.threadId && view.threadId !== threadId ? [] : [view.file],
    ),
  ),
];
