import { useCallback, useSyncExternalStore } from "react";

/**
 * Page sends whose delivery has not settled, by message ID. A send shows in its chat at once; what
 * remembers it on the Page, such as a Prompt's record, says Sending… until this settles and only
 * then follows the chat's own account of the message.
 */
const pending = new Set<string>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of [...listeners]) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Holds a message as on its way until its delivery settles, either way. */
export function trackPageChatDelivery(messageId: string, delivered: Promise<void>): void {
  pending.add(messageId);
  notify();
  const settle = () => {
    pending.delete(messageId);
    notify();
  };
  delivered.then(settle, settle);
}

export function usePageChatDeliveryPending(messageId: string | null | undefined): boolean {
  const read = useCallback(() => Boolean(messageId) && pending.has(messageId!), [messageId]);
  return useSyncExternalStore(subscribe, read, read);
}
