import { sidebarSectionContainerId, type SidebarSectionItem } from "../../shared/sidebar-sections";

/** One list of chats in the sidebar, its rows in the order it shows them. */
export interface SidebarChatList {
  readonly id: string;
  /** Collapsed, or left out by its reader: the list shows only the chat on screen. */
  readonly folded: boolean;
  readonly threadKeys: readonly string[];
}

/**
 * A list with the chat on screen in it exactly when the chat belongs there, so that chat always
 * has one row. `clock` is what the list reads its chats by, newest first: a chat it has not read
 * takes its place among the others, which for an old one is after them. A list still holding a
 * chat that has left lets it go.
 */
export function listWithShownChat<Chat extends { readonly id: string }>(
  chats: readonly Chat[],
  shown: Chat | null,
  belongs: boolean,
  clock: (chat: Chat) => number,
): readonly Chat[] {
  if (!shown || chats.some((chat) => chat.id === shown.id) === belongs) return chats;
  if (!belongs) return chats.filter((chat) => chat.id !== shown.id);
  const older = chats.findIndex((chat) => clock(chat) < clock(shown));
  return older < 0 ? [...chats, shown] : chats.toSpliced(older, 0, shown);
}

/** The rows on show, top to bottom, which moving from chat to chat steps through. */
export function shownSidebarThreadKeys(
  lists: readonly SidebarChatList[],
  currentThreadKey: string | null,
): readonly string[] {
  return [
    ...new Set(
      lists.flatMap(({ folded, threadKeys }) =>
        folded ? threadKeys.filter((threadKey) => threadKey === currentThreadKey) : threadKeys,
      ),
    ),
  ];
}

/**
 * The lists the reader's Sections hold in the Project tree, in Section and placement order. A
 * Project placed in a Section brings its own list, folded with the Section around it.
 */
export function sidebarSectionLists(input: {
  readonly sectionIds: readonly string[];
  readonly itemsBySectionId: ReadonlyMap<string, readonly SidebarSectionItem[]>;
  readonly collapsed: (sectionId: string) => boolean;
  /** Undefined for a chat that has left the Section's list, as a settled one has. */
  readonly threadKey: (
    session: Extract<SidebarSectionItem, { kind: "session" }>["session"],
  ) => string | undefined;
  readonly projectList: (projectId: string) => SidebarChatList | null;
}): readonly SidebarChatList[] {
  return input.sectionIds.flatMap((sectionId) => {
    const collapsed = input.collapsed(sectionId);
    return (input.itemsBySectionId.get(sectionId) ?? []).flatMap((item): SidebarChatList[] => {
      if (item.kind === "project") {
        const list = input.projectList(item.project.projectId);
        return list ? [{ ...list, folded: collapsed || list.folded }] : [];
      }
      const threadKey = input.threadKey(item.session);
      return threadKey
        ? [{ id: sidebarSectionContainerId(sectionId), folded: collapsed, threadKeys: [threadKey] }]
        : [];
    });
  });
}
