import type { InfiniteData } from "@tanstack/react-query";
import {
  inboxNewChatAction,
  inboxRowKey,
  inboxScopeKey,
  inboxScopeProjectId,
  type InboxBatch,
  type InboxFollowUpDestination,
  type InboxItem,
  type InboxScope,
  type InboxSendInput,
  type InboxStreamInput,
  type InboxWindow,
} from "../../../shared/inbox";
import { awaitsIntent, createCacheIntents, type LocalIntent } from "@/lib/local-intents";
import { inboxStreamTime } from "./inbox-presentation";

/** Where a list's rows wait: the Inbox, Follow-ups beside it, or set aside. */
export type InboxWaitingFilter = NonNullable<InboxStreamInput["filter"]>;

/** What a gesture does to the Inbox's rows, shown until each list reads Core's commit of it. */
export type InboxChange =
  /** Decided rows leave the list they wait in. */
  | { readonly kind: "leave"; readonly items: readonly InboxItem[] }
  /** Rows wait again in the Inbox or Follow-ups: sent, brought back early, or undone. */
  | { readonly kind: "enter"; readonly items: readonly InboxItem[] }
  /** Rows stand where the reader arranged them: in the Inbox or Follow-ups, in a batch or none. */
  | { readonly kind: "arrange"; readonly items: readonly InboxItem[] }
  | { readonly kind: "rename_batch"; readonly batchId: string; readonly name: string }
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

/** The batches of these rows, holding the rows that moved only where they now stand. */
const withMembers = (
  items: readonly InboxItem[],
  moved: readonly InboxItem[],
  standing: readonly InboxItem[],
): readonly InboxItem[] => {
  const movedIds = new Set(moved.map((item) => item.pageId));
  return items.map((item) => {
    const { batch } = item;
    if (!batch) return item;
    const members = [
      ...batch.members.filter(({ pageId }) => !movedIds.has(pageId)),
      ...standing
        .filter((other) => other.batch?.batchId === batch.batchId)
        .map((other) => other.basis),
    ];
    return { ...item, batch: { ...batch, members } };
  });
};

const without = (items: readonly InboxItem[], gone: readonly InboxItem[]): readonly InboxItem[] => {
  const left = new Set(gone.map(waitKey));
  return withMembers(
    items.filter((item) => !left.has(waitKey(item))),
    gone,
    [],
  );
};

function applyInboxChange(
  items: readonly InboxItem[],
  change: InboxChange,
  list: { readonly scope: InboxScope; readonly filter: InboxWaitingFilter },
): readonly InboxItem[] {
  const waitsHere = (item: InboxItem) => item.place === list.filter && showsScope(list.scope, item);
  switch (change.kind) {
    case "edit": {
      const edited = new Set(change.pageIds);
      return items.map((item) => (edited.has(item.pageId) ? { ...item, ...change.patch } : item));
    }
    case "rename_batch":
      return items.map((item) =>
        item.batch?.batchId === change.batchId
          ? { ...item, batch: { ...item.batch, name: change.name } }
          : item,
      );
    case "leave":
      return without(items, change.items);
    case "enter":
      return list.filter === "snoozed"
        ? without(items, change.items)
        : withMembers(
            placeInStream(items, change.items.filter(waitsHere)),
            change.items,
            change.items,
          );
    case "arrange": {
      // Only rows that wait now can be arranged, so what was set aside stays as it is.
      if (list.filter === "snoozed") return items;
      const arranged = new Map(change.items.map((item) => [waitKey(item), item]));
      const kept = items.flatMap((item) => {
        const now = arranged.get(waitKey(item)) ?? item;
        return now === item || waitsHere(now) ? [now] : [];
      });
      return withMembers(
        placeInStream(kept, change.items.filter(waitsHere)),
        change.items,
        change.items,
      );
    }
  }
}

/** The rows of the Inbox, of Follow-ups or of what was set aside, as the reader's gestures leave them. */
export function presentInboxItems(
  data: InfiniteData<InboxWindow> | undefined,
  intents: InboxIntents,
  list: { readonly scope: InboxScope; readonly filter: InboxWaitingFilter },
): readonly InboxItem[] {
  if (!data) return [];
  const readThrough = Math.min(...data.pages.map((page) => page.projectionRevision));
  return intents
    .filter((intent) => awaitsIntent(intent, readThrough))
    .reduce<readonly InboxItem[]>(
      (items, { change }) => applyInboxChange(items, change, list),
      data.pages.flatMap((page) => page.items),
    );
}

/** The batch a person starts, as Core first describes it: one new chat asked for its name. */
const newBatch = (
  { batchId, name }: Extract<InboxFollowUpDestination, { kind: "new_batch" }>,
  items: readonly InboxItem[],
): InboxBatch => {
  const projects = new Set(items.map((item) => inboxScopeProjectId(item.scope)));
  const [projectId = null] = projects.size === 1 ? projects : [];
  return {
    batchId,
    name,
    origin: "user",
    action: inboxNewChatAction(projectId, name),
    rationale: null,
    producedBy: null,
    targetProjectName: null,
    chat: null,
    members: [],
  };
};

/**
 * Rows as an arrangement leaves them, given the batches in view. Nodex's advice about a follow-up
 * no longer holds once the reader has placed it.
 */
export function arrangeInboxItems(
  items: readonly InboxItem[],
  destination: InboxFollowUpDestination,
  batches: readonly InboxBatch[],
): readonly InboxItem[] {
  if (destination.kind === "inbox")
    return items.map((item) => ({ ...item, place: "inbox", movedToInbox: true, batch: null }));
  if (destination.kind === "follow_ups")
    return items.map((item) => ({
      ...item,
      place: "follow_ups",
      movedToInbox: false,
      important: false,
    }));
  const batch =
    destination.kind === "new_batch"
      ? newBatch(destination, items)
      : destination.kind === "batch"
        ? (batches.find(({ batchId }) => batchId === destination.batchId) ?? null)
        : null;
  return items.map((item) => ({
    ...item,
    batch,
    proposal: null,
    suggestionState: "none",
    suggestionError: null,
  }));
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
  place: "inbox",
  movedToInbox: false,
  batch: null,
  location: { kind: "inbox" },
  proposal: null,
  automationDecision: null,
  agent: intent.agent ?? null,
  revision: 0,
  basis: { pageId: intent.pageId, contentHash: "" },
});

/**
 * Whether a row is a message as this window sent it rather than as Core lists it: it holds no
 * content Core has read, and its Page may not exist yet.
 */
export const isSentInboxItem = (item: InboxItem): boolean => item.basis.contentHash === "";

/** Whether a send waits in the Inbox: a reply goes to its chat, and a start already has one. */
export const waitsInInbox = (intent: InboxSendInput): boolean =>
  !intent.replyToPageId && !intent.start;
