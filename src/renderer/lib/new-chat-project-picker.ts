import { useEffect, useEffectEvent } from "react";
import type { CodexComposerIntent } from "../../shared/types";
import { composerDraftIntents, requestComposerFocus } from "./composer-draft-intents";

type Listener = () => void;

/**
 * Asks one unstarted chat to open its Project picker. The composer takes the keyboard first, so
 * the picker opens over the place it returns to, and a chat still loading opens it on arrival.
 */
function createNewChatProjectPicker() {
  let request: {
    sessionId: string;
    focus: CodexComposerIntent;
  } | null = null;
  const pickers = new Map<string, Set<Listener>>();
  const settle = (sessionId: string) => {
    const open = pickers.get(sessionId);
    if (!open || request?.sessionId !== sessionId) return;
    const chat = { kind: "session", sessionId } as const;
    if (composerDraftIntents.read(chat) === request.focus) return;
    request = null;
    // The person can move the keyboard elsewhere while the chat loads; the picker then stays shut.
    if (composerDraftIntents.holdsKeyboard(chat)) for (const listener of open) listener();
  };
  return {
    /** Whether this chat shows a picker now, so it can be opened without going anywhere. */
    isShown: (sessionId: string) => pickers.has(sessionId),
    open(sessionId: string) {
      const chat = { kind: "session", sessionId } as const;
      request = { sessionId, focus: composerDraftIntents.read(chat) ?? requestComposerFocus(chat) };
      settle(sessionId);
    },
    register(sessionId: string, onOpen: Listener) {
      const listeners = pickers.get(sessionId) ?? new Set<Listener>();
      pickers.set(sessionId, listeners);
      listeners.add(onOpen);
      const unsubscribe = composerDraftIntents.subscribe({ kind: "session", sessionId }, () =>
        settle(sessionId),
      );
      settle(sessionId);
      return () => {
        unsubscribe();
        listeners.delete(onOpen);
        if (listeners.size === 0) pickers.delete(sessionId);
      };
    },
  };
}

export const newChatProjectPicker = createNewChatProjectPicker();

/** Lets the chat's Project picker be opened from anywhere, while it is shown and enabled. */
export function useNewChatProjectPickerRequests(sessionId: string | null, onOpen: () => void) {
  const open = useEffectEvent(onOpen);
  useEffect(
    () => (sessionId ? newChatProjectPicker.register(sessionId, () => open()) : undefined),
    [sessionId],
  );
}
