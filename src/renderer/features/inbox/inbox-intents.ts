import type { InfiniteData } from "@tanstack/react-query";
import {
  inboxRowKey,
  inboxScopeKey,
  type InboxItem,
  type InboxScope,
  type InboxSendInput,
  type InboxWindow,
} from "../../../shared/inbox";
import { awaitsIntent, createCacheIntents, type LocalIntent } from "@/lib/local-intents";
import { inboxStreamTime } from "./inbox-presentation";

/** What a gesture does to the Inbox's rows, shown until each list reads Core's commit of it. */
export type InboxChange =
  /** Decided rows leave the list they wait in. */
  | { readonly kind: "leave"; readonly items: readonly InboxItem[] }
  /** Rows enter the Inbox: sent, brought back early, or undone. */
  | { readonly kind: "enter"; readonly items: readonly InboxItem[] }
  | {
      readonly kind: "edit";
      readonly pageIds: readonly string[];
      readonly patch: Partial<Pick<InboxItem, "kind" | "important" | "snooze">>;
    };

export type InboxIntents = readonly LocalIntent<InboxChange>[];

export const { storeFor: inboxIntentsFor, useIntents: useInboxIntents } =
  createCacheIntents<InboxChange>();

/** One wait of one row: a Page that asks again is another row to answer. */
const waitKey = (item: InboxItem): string =>
  `${inboxRowKey(item)}:${item.turn?.turn.episode ?? ""}`;

/**
 * Puts items a list does not hold where they belong in the newest-first stream: before the first
 * one that entered it earlier.
 */
export function placeInStream(
  items: readonly InboxItem[],
  entering: readonly InboxItem[],
): readonly InboxItem[] {
  const listed = new Set(items.map(inboxRowKey));
  const missing = entering.filter((item) => !listed.has(inboxRowKey(item)));
  if (missing.length === 0) return items;
  const merged = [...items];
  for (const item of missing) {
    const index = merged.findIndex(
      (other) => Date.parse(inboxStreamTime(other)) < Date.parse(inboxStreamTime(item)),
    );
    merged.splice(index === -1 ? merged.length : index, 0, item);
  }
  return merged;
}

const showsScope = (list: InboxScope, item: InboxItem): boolean =>
  list.kind === "all" || inboxScopeKey(list) === inboxScopeKey(item.scope);

/** The rows of the Inbox, or of what was set aside, as the reader's own gestures leave them. */
export function presentInboxItems(
  data: InfiniteData<InboxWindow> | undefined,
  intents: InboxIntents,
  list: { readonly scope: InboxScope; readonly snoozed: boolean },
): readonly InboxItem[] {
  if (!data) return [];
  let items: readonly InboxItem[] = data.pages.flatMap((page) => page.items);
  const readThrough = Math.min(...data.pages.map((page) => page.projectionRevision));
  for (const intent of intents) {
    if (!awaitsIntent(intent, readThrough)) continue;
    const { change } = intent;
    if (change.kind === "edit") {
      const edited = new Set(change.pageIds);
      items = items.map((item) => (edited.has(item.pageId) ? { ...item, ...change.patch } : item));
    } else if (change.kind === "leave" || list.snoozed) {
      const left = new Set(change.items.map(waitKey));
      items = items.filter((item) => !left.has(waitKey(item)));
    } else
      items = placeInStream(
        items,
        change.items.filter((item) => showsScope(list.scope, item)),
      );
  }
  return items;
}

/** A message as the Inbox lists it from the moment it is sent; Core adds its Page and advice. */
export const sentInboxItem = (intent: InboxSendInput): InboxItem => ({
  pageId: intent.pageId,
  rowKind: "intake",
  turn: null,
  snooze: null,
  pageKey: null,
  pageStatus: null,
  title: intent.title ?? "",
  titleProvisional: intent.title === undefined,
  body: intent.body,
  bodyTruncated: false,
  bodyEditable: false,
  submittedAt: new Date(intent.issuedAt).toISOString(),
  source: { kind: "user" },
  replyToPageId: null,
  kind: null,
  important: false,
  waiting: true,
  suggestionState: "none",
  suggestionError: null,
  scope: intent.scope.kind === "project" ? intent.scope : { kind: "library" },
  location: { kind: "inbox" },
  proposal: null,
  automationDecision: null,
  agent: intent.agent ?? null,
  revision: 0,
  basis: { pageId: intent.pageId, contentHash: "" },
});

/** Whether a send waits in the Inbox: a reply goes to its chat, and a start already has one. */
export const waitsInInbox = (intent: InboxSendInput): boolean =>
  !intent.replyToPageId && !intent.start;
