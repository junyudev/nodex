import { useSyncExternalStore } from "react";
import type { ConnectionMark } from "../../shared/connection-marks";
import type { ProviderKeySettings } from "../../shared/provider-keys";
import { providerKeysRuntime } from "./provider-keys-runtime";

/*
 * Which mark each custom endpoint has. Chats, menus and usage know an Agent only by its instance,
 * so the window keeps one copy of the marks: the first one shown reads the connections, and every
 * change Main broadcasts after that reaches all of them at once.
 */

const listeners = new Set<() => void>();
let marks: ReadonlyMap<string, ConnectionMark> = new Map();
let following = false;

function show({ connections }: ProviderKeySettings) {
  marks = new Map(connections.flatMap(({ id, mark }) => (mark ? [[id, mark] as const] : [])));
  for (const listener of listeners) listener();
}

function follow() {
  following = true;
  let changed = false;
  providerKeysRuntime.subscribe((settings) => {
    changed = true;
    show(settings);
  });
  void providerKeysRuntime
    .read()
    .then((settings) => {
      // A change that arrived during the read is newer than what it returns.
      if (!changed) show(settings);
    })
    // The key icon stands in until a change brings the marks.
    .catch(() => undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!following) follow();
  return () => listeners.delete(listener);
}

/** A connection's mark; null until it is read, and for one this computer no longer has. */
export const useConnectionMark = (connectionId: string): ConnectionMark | null =>
  useSyncExternalStore(subscribe, () => marks.get(connectionId) ?? null);
