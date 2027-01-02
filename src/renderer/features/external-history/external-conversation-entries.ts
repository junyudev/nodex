import type { ExternalConversationItem } from "../../../shared/external-history";

/** What a reader sees as one thing: a message, or everything Claude did before the next one. */
export type ExternalConversationEntry =
  | { readonly kind: "message"; readonly item: ExternalConversationItem }
  | { readonly kind: "actions"; readonly items: readonly ExternalConversationItem[] };

export function externalConversationEntries(
  items: readonly ExternalConversationItem[],
): readonly ExternalConversationEntry[] {
  const entries: ExternalConversationEntry[] = [];
  let actions: ExternalConversationItem[] | null = null;
  for (const item of items) {
    if (item.role === "user" || item.role === "assistant") {
      entries.push({ kind: "message", item });
      actions = null;
    } else if (actions) actions.push(item);
    else {
      actions = [item];
      entries.push({ kind: "actions", items: actions });
    }
  }
  return entries;
}
