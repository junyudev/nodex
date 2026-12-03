import { fromMarkdown } from "mdast-util-from-markdown";
import { directiveFromMarkdown } from "mdast-util-directive";
import { directive } from "micromark-extension-directive";
import type { Nodes } from "mdast";
import { prepareConversationVisualizationMarkers } from "./conversation-markdown-display";

/** Capture only ordinary documents owned by this reply. Cross-thread references resolve at display. */
export function responseVisualizationFiles(text: string, threadId: string): string[] {
  if (!text.includes("::codex-inline-vis") && !text.includes("\uE200visualize\uE202")) return [];
  const root = fromMarkdown(prepareConversationVisualizationMarkers(text), {
    extensions: [directive()],
    mdastExtensions: [directiveFromMarkdown()],
  });
  const files = new Set<string>();
  const visit = (node: Nodes) => {
    if (node.type !== "leafDirective" && "children" in node) {
      node.children.forEach(visit);
      return;
    }
    if (node.type !== "leafDirective" || node.name !== "codex-inline-vis") return;
    const attributes = node.attributes;
    if (attributes?.threadId && attributes.threadId !== threadId) return;
    const file = attributes?.file ?? attributes?.path;
    if (file) files.add(file);
  };
  visit(root);
  return [...files];
}
