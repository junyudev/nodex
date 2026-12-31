import { useState } from "react";
import {
  inboxRowKey,
  MAX_INBOX_BATCH_PAGES,
  type InboxItem,
  type InboxPageBasis,
} from "../../../shared/inbox";
import type { InboxDispatchDraft } from "./inbox-dispatch-editor";
import type { InboxView } from "./inbox-viewport";
import type { InboxDispatchDrafts } from "./use-inbox";

type InboxRow = Pick<InboxItem, "rowKind" | "pageId">;

export const messageRow = ({ pageId }: Pick<InboxPageBasis, "pageId">): InboxRow => ({
  rowKind: "intake",
  pageId,
});

/** The draft without the messages that left it, or null once it is for none. */
export function draftWithout(
  draft: InboxDispatchDraft,
  hasLeft: (message: InboxPageBasis) => boolean,
): InboxDispatchDraft | null {
  const basis = draft.basis?.filter((message) => !hasLeft(message));
  if (basis?.length === draft.basis?.length) return draft;
  return basis?.length ? { ...draft, basis } : null;
}

/**
 * The rows selected in one view of the Inbox. What is written for several messages holds them, so
 * a message selected meanwhile joins it and one deselected leaves it: what is marked is what is
 * sent. The last message stays until the words are cancelled, so a checkbox never takes them away.
 */
export function useInboxSelection({
  view,
  rows,
  drafts: { drafts, edit },
}: {
  readonly view: InboxView;
  /** The rows of that view that can be decided now. */
  readonly rows: readonly InboxItem[];
  readonly drafts: InboxDispatchDrafts;
}) {
  const [ticked, setTicked] = useState({ view, keys: new Set() as ReadonlySet<string> });
  if (ticked.view !== view) setTicked({ view, keys: new Set() });
  const basis = drafts.bulk?.basis ?? [];
  const written = new Set(basis.map((message) => inboxRowKey(messageRow(message))));
  // Messages that were sent have left their rows; their words wait in case Core refuses them.
  const draft = rows.some((row) => written.has(inboxRowKey(row))) ? (drafts.bulk ?? null) : null;
  const selected = draft ? written : ticked.keys;

  const choose = (keys: ReadonlySet<string>) => setTicked({ view, keys });
  const tick = (keys: readonly string[], selects: boolean) =>
    setTicked((current) => {
      const next = new Set(current.keys);
      for (const key of keys) {
        if (selects) next.add(key);
        else next.delete(key);
      }
      return { ...current, keys: next };
    });

  return {
    selected,
    items: rows.filter((row) => selected.has(inboxRowKey(row))),
    /** What is being written for the selected messages together. */
    draft,
    choose,
    /** Selects or deselects one row; undefined where the open draft cannot take or spare it. */
    toggle: (row: InboxItem): (() => void) | undefined => {
      const key = inboxRowKey(row);
      const selects = !selected.has(key);
      if (!draft) return () => tick([key], selects);
      if (selects)
        return row.rowKind === "intake" && basis.length < MAX_INBOX_BATCH_PAGES
          ? () => edit("bulk", { ...draft, basis: [...basis, row.basis] })
          : undefined;
      return basis.length > 1
        ? () =>
            edit(
              "bulk",
              draftWithout(draft, ({ pageId }) => pageId === row.pageId),
            )
        : undefined;
    },
    /** Selects several rows at once; a draft takes them one by one. */
    tick: draft ? undefined : tick,
    write: (next: InboxDispatchDraft | null) => {
      // The rows go with the words, and are selected as before once those are cancelled.
      if (!draft || !next) choose(next ? new Set() : selected);
      edit("bulk", next);
    },
    /** Rows that were handled are no longer selected; ones selected since then still are. */
    leave: (handled: readonly InboxRow[]) => {
      const keys = new Set(handled.map(inboxRowKey));
      tick([...keys], false);
      edit("bulk", (current) =>
        draftWithout(current, (message) => keys.has(inboxRowKey(messageRow(message)))),
      );
    },
  };
}
