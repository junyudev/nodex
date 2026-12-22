import { useSyncExternalStore } from "react";
import { inboxScopeKey, type InboxScope } from "../../shared/inbox";

/**
 * An Inbox's views: what needs the reader now, what Agents noticed beside their work, what was set
 * aside to need the reader later, and what was handled or done.
 */
export const INBOX_VIEW_ORDER = ["inbox", "follow_ups", "snoozed", "activity"] as const;
export type InboxView = (typeof INBOX_VIEW_ORDER)[number];

/** Opens a message where it is: waiting in the Inbox or in Follow-ups, or handled in Activity. */
interface InboxEntryOpen {
  readonly pageId: string;
  readonly scope: InboxScope;
  readonly view: InboxView;
}
let pending: InboxEntryOpen | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const requestInboxEntryOpen = (request: InboxEntryOpen) => {
  pending = request;
  for (const listener of listeners) listener();
};
export const consumeInboxEntryOpen = (request: InboxEntryOpen) => {
  if (pending !== request) return;
  pending = null;
  for (const listener of listeners) listener();
};
/** Window-local presentation intent survives navigation until its Inbox mounts. */
export const useInboxEntryOpen = (scope: InboxScope) =>
  useSyncExternalStore(subscribe, () =>
    pending && inboxScopeKey(pending.scope) === inboxScopeKey(scope) ? pending : null,
  );
