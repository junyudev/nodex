import { inboxRowKey, type InboxItem } from "../../../shared/inbox";

type InboxChatRef = NonNullable<NonNullable<InboxItem["turn"]>["active_chat"]>;

/** One line of a chat's results. */
export interface InboxTurnLine {
  readonly item: InboxItem;
  /** Rows this line speaks for: a chat asks its question once, whichever Page it is about. */
  readonly items: readonly InboxItem[];
}

/** Several Pages one chat is working on, waiting for the reader together. */
export interface InboxTurnGroup {
  readonly chat: InboxChatRef;
  readonly items: readonly InboxItem[];
  readonly lines: readonly InboxTurnLine[];
  readonly reviews: readonly InboxItem[];
}

export type InboxStreamRow =
  | { readonly kind: "row"; readonly key: string; readonly item: InboxItem }
  | {
      readonly kind: "group";
      readonly key: string;
      /** The group's latest row, whose time places it in the stream. */
      readonly item: InboxItem;
      readonly group: InboxTurnGroup;
    };

const chatOf = (item: InboxItem): InboxChatRef | null =>
  item.rowKind === "turn" ? (item.turn?.active_chat ?? null) : null;

/** The chat itself asks these, so every Page it works on repeats the same words. */
const askedByChat = (item: InboxItem) =>
  item.turn?.turn.reason === "question" || item.turn?.turn.reason === "approval";

function turnLines(items: readonly InboxItem[]): readonly InboxTurnLine[] {
  const asked = new Map<string, InboxItem[]>();
  const lines: { item: InboxItem; items: InboxItem[] }[] = [];
  for (const item of items) {
    if (!askedByChat(item)) {
      lines.push({ item, items: [item] });
      continue;
    }
    const words = `${item.turn?.turn.reason}\n${item.body}`;
    const same = asked.get(words);
    if (same) {
      same.push(item);
      continue;
    }
    const line = { item, items: [item] };
    asked.set(words, line.items);
    lines.push(line);
  }
  return lines;
}

/**
 * The stream, oldest first, with the Turns of one chat gathered where its latest one stands, so a
 * batch comes back as one row however many Pages it covered.
 */
export function inboxStreamRows(items: readonly InboxItem[]): readonly InboxStreamRow[] {
  const byChat = new Map<string, InboxItem[]>();
  for (const item of items) {
    const chat = chatOf(item);
    if (chat) byChat.set(chat.session_id, [...(byChat.get(chat.session_id) ?? []), item]);
  }
  return items.flatMap((item): readonly InboxStreamRow[] => {
    const chat = chatOf(item);
    const together = chat ? (byChat.get(chat.session_id) ?? []) : [];
    if (!chat || together.length < 2) return [{ kind: "row", key: inboxRowKey(item), item }];
    if (together.at(-1) !== item) return [];
    return [
      {
        kind: "group",
        key: `chat:${chat.session_id}`,
        item,
        group: {
          chat,
          items: together,
          lines: turnLines(together),
          reviews: together.filter((row) => row.turn?.turn.reason === "review"),
        },
      },
    ];
  });
}
